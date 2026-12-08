import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { AVATARS_DIR, DATA_DIR, EXCLUSIVES_DIR, db } from './db.ts';
import { pgDb, isCloudSqlConfigured } from '../src/db/index.ts';
import {
  adminCredentials,
  adminRoles,
  attachments,
  avatarBlobs,
  blockedUsers,
  callLogs,
  conversationMembers,
  conversations,
  encryptionPublicKeys,
  messageReactions,
  messages,
  mikoVoiceUsage,
  pinnedChats,
  platformSettings,
  profiles,
  pushSubscriptions,
  storageErrors,
  translateAccessCodes,
  translateFreeCooldowns,
  translateJobFiles,
  translateJobs,
  translatePoopDailyClaims,
  userConversationPrefs,
  userDevices,
  userInvites,
  userReports,
  userSettings,
} from '../src/db/schema.ts';

let hydrationDone = false;
let hydrationInFlight: Promise<void> | null = null;
let lastStaleSyncCheckAt = 0;

export function isCloudSqlActive(): boolean {
  return isCloudSqlConfigured() && pgDb !== null;
}

async function ensureCloudSqlAdditiveSchema(): Promise<void> {
  if (!pgDb) return;
  try {
    const colRes = await pgDb.execute(
      sql.raw(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`
      )
    );
    const existingCols = new Set(
      ((colRes.rows || []) as Array<{ table_name: string; column_name: string }>).map(
        (r) => `${r.table_name}.${r.column_name}`
      )
    );
    const neededAlters: string[] = [];
    if (!existingCols.has('conversations.disappearing_seconds')) {
      neededAlters.push('ALTER TABLE conversations ADD COLUMN IF NOT EXISTS disappearing_seconds integer NOT NULL DEFAULT 0;');
    }
    if (!existingCols.has('messages.expires_at')) {
      neededAlters.push('ALTER TABLE messages ADD COLUMN IF NOT EXISTS expires_at text;');
    }
    if (!existingCols.has('messages.recovery_ciphertext')) {
      neededAlters.push('ALTER TABLE messages ADD COLUMN IF NOT EXISTS recovery_ciphertext text;');
    }
    if (!existingCols.has('user_settings.chat_lock_pin_hash')) {
      neededAlters.push('ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS chat_lock_pin_hash text;');
    }
    if (!existingCols.has('user_settings.vault_key_bundle')) {
      neededAlters.push('ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS vault_key_bundle text;');
    }
    if (!existingCols.has('call_logs.offer_sdp')) {
      neededAlters.push('ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS offer_sdp text;');
    }
    if (!existingCols.has('call_logs.answer_sdp')) {
      neededAlters.push('ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS answer_sdp text;');
    }
    if (!existingCols.has('call_logs.caller_ice_json')) {
      neededAlters.push('ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS caller_ice_json text;');
    }
    if (!existingCols.has('call_logs.callee_ice_json')) {
      neededAlters.push('ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS callee_ice_json text;');
    }
    if (!existingCols.has('call_logs.caller_cleared')) {
      neededAlters.push('ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS caller_cleared integer NOT NULL DEFAULT 0;');
    }
    if (!existingCols.has('call_logs.callee_cleared')) {
      neededAlters.push('ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS callee_cleared integer NOT NULL DEFAULT 0;');
    }
    if (!existingCols.has('attachments.b2_file_id')) {
      neededAlters.push('ALTER TABLE attachments ADD COLUMN IF NOT EXISTS b2_file_id text;');
    }
    if (!existingCols.has('attachments.b2_file_name')) {
      neededAlters.push('ALTER TABLE attachments ADD COLUMN IF NOT EXISTS b2_file_name text;');
    }
    if (!existingCols.has('attachments.b2_bucket_id')) {
      neededAlters.push('ALTER TABLE attachments ADD COLUMN IF NOT EXISTS b2_bucket_id text;');
    }
    if (!existingCols.has('attachments.b2_download_url')) {
      neededAlters.push('ALTER TABLE attachments ADD COLUMN IF NOT EXISTS b2_download_url text;');
    }
    if (!existingCols.has('attachments.b2_expires_at')) {
      neededAlters.push('ALTER TABLE attachments ADD COLUMN IF NOT EXISTS b2_expires_at text;');
    }
    if (!existingCols.has('attachments.retention_days')) {
      neededAlters.push('ALTER TABLE attachments ADD COLUMN IF NOT EXISTS retention_days integer;');
    }
    if (!existingCols.has('attachments.storage_provider')) {
      neededAlters.push("ALTER TABLE attachments ADD COLUMN IF NOT EXISTS storage_provider text NOT NULL DEFAULT 'local';");
    }
    for (const alterSql of neededAlters) {
      await pgDb.execute(sql.raw(alterSql));
    }
    if (!existingCols.has('miko_voice_usage.user_id')) {
      await pgDb.execute(
        sql.raw(`CREATE TABLE IF NOT EXISTS miko_voice_usage (
          user_id text NOT NULL,
          day text NOT NULL,
          seconds integer NOT NULL DEFAULT 0,
          PRIMARY KEY (user_id, day)
        );`)
      );
    }
  } catch (err) {
    console.warn('[cloudsql-sync] additive schema check warning:', err instanceof Error ? err.message : err);
  }
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function ensureCloudSqlHydrated(forceMerge = false): Promise<void> {
  if (!pgDb) return;
  if (hydrationDone && !forceMerge) return;
  if (hydrationInFlight) return hydrationInFlight;

  hydrationInFlight = (async () => {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await ensureCloudSqlAdditiveSchema();

        const localProfileCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM profiles').get() as { cnt: number })?.cnt || 0
        );
        const localAdminCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM admin_credentials').get() as { cnt: number })?.cnt || 0
        );
        const localConvCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM conversations').get() as { cnt: number })?.cnt || 0
        );
        const localMsgCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as { cnt: number })?.cnt || 0
        );
        const localDeviceCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM user_devices').get() as { cnt: number })?.cnt || 0
        );
        const localTranslateJobsCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM translate_jobs').get() as { cnt: number })?.cnt || 0
        );
        const localTranslateCodesCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM translate_access_codes').get() as { cnt: number })?.cnt || 0
        );
        const localTranslateClaimsCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM translate_poop_daily_claims').get() as { cnt: number })?.cnt || 0
        );
        const localTranslateCooldownsCount = Number(
          (db.prepare('SELECT COUNT(*) AS cnt FROM translate_free_cooldowns').get() as { cnt: number })?.cnt || 0
        );

        const [
          pgProfRes,
          pgConvRes,
          pgMsgRes,
          pgDevRes,
          pgTrJobRes,
          pgTrCodeRes,
          pgTrClaimRes,
          pgTrCooldownRes,
        ] = await Promise.all([
          pgDb.select({ cnt: sql<number>`count(*)::int` }).from(profiles),
          pgDb.select({ cnt: sql<number>`count(*)::int` }).from(conversations),
          pgDb.select({ cnt: sql<number>`count(*)::int` }).from(messages),
          pgDb.select({ cnt: sql<number>`count(*)::int` }).from(userDevices),
          pgDb.select({ cnt: sql<number>`count(*)::int` }).from(translateJobs),
          pgDb.select({ cnt: sql<number>`count(*)::int` }).from(translateAccessCodes),
          pgDb.select({ cnt: sql<number>`count(*)::int` }).from(translatePoopDailyClaims),
          pgDb.select({ cnt: sql<number>`count(*)::int` }).from(translateFreeCooldowns),
        ]);
        const pgProfileCount = Number(pgProfRes[0]?.cnt || 0);
        const pgConvCount = Number(pgConvRes[0]?.cnt || 0);
        const pgMsgCount = Number(pgMsgRes[0]?.cnt || 0);
        const pgDeviceCount = Number(pgDevRes[0]?.cnt || 0);
        const pgTranslateJobsCount = Number(pgTrJobRes[0]?.cnt || 0);
        const pgTranslateCodesCount = Number(pgTrCodeRes[0]?.cnt || 0);
        const pgTranslateClaimsCount = Number(pgTrClaimRes[0]?.cnt || 0);
        const pgTranslateCooldownsCount = Number(pgTrCooldownRes[0]?.cnt || 0);

        // If local SQLite already has profiles that Cloud SQL doesn't have yet, backfill once
        if (localProfileCount > 0 && pgProfileCount === 0) {
          await backfillLocalToCloudSql();
          hydrationDone = true;
          lastStaleSyncCheckAt = Date.now();
          return;
        }

        // Only skip merging if local SQLite already has at least as many records across all core & translate tables
        if (
          !forceMerge &&
          localProfileCount > 0 &&
          localAdminCount > 0 &&
          localProfileCount >= pgProfileCount &&
          localConvCount >= pgConvCount &&
          localMsgCount >= pgMsgCount &&
          localDeviceCount >= pgDeviceCount &&
          localTranslateJobsCount >= pgTranslateJobsCount &&
          localTranslateCodesCount >= pgTranslateCodesCount &&
          localTranslateClaimsCount >= pgTranslateClaimsCount &&
          localTranslateCooldownsCount >= pgTranslateCooldownsCount
        ) {
          hydrationDone = true;
          lastStaleSyncCheckAt = Date.now();
          return;
        }

        const [
          pgSettings,
          pgAdminCreds,
          pgProfiles,
          pgUserSettings,
          pgPublicKeys,
          pgDevices,
          pgInvites,
          pgConvs,
          pgMembers,
          pgMsgs,
          pgAttachments,
          pgReactions,
          pgPins,
          pgConvPrefs,
          pgBlocks,
          pgReports,
          pgRoles,
          pgCallLogs,
          pgPushSubs,
          pgTranslateCodes,
          pgTranslateClaims,
          pgTranslateCooldowns,
          pgTranslateJobs,
          pgMikoVoiceUsage,
        ] = await Promise.all([
          pgDb.select().from(platformSettings),
          pgDb.select().from(adminCredentials),
          pgDb.select().from(profiles),
          pgDb.select().from(userSettings),
          pgDb.select().from(encryptionPublicKeys),
          pgDb.select().from(userDevices),
          pgDb.select().from(userInvites),
          pgDb.select().from(conversations),
          pgDb.select().from(conversationMembers),
          pgDb.select().from(messages),
          pgDb.select().from(attachments),
          pgDb.select().from(messageReactions),
          pgDb.select().from(pinnedChats),
          pgDb.select().from(userConversationPrefs),
          pgDb.select().from(blockedUsers),
          pgDb.select().from(userReports),
          pgDb.select().from(adminRoles),
          pgDb.select().from(callLogs),
          pgDb.select().from(pushSubscriptions),
          pgDb.select().from(translateAccessCodes),
          pgDb.select().from(translatePoopDailyClaims),
          pgDb.select().from(translateFreeCooldowns),
          pgDb.select().from(translateJobs),
          pgDb.select().from(mikoVoiceUsage).catch(() => []),
        ]);

        if (
          pgProfiles.length === 0 &&
          pgAdminCreds.length === 0 &&
          pgSettings.length === 0
        ) {
          // Seed initial platform settings from local SQLite into Cloud SQL on first ever boot
          await persistPlatformSettingsToCloud();
          if (localAdminCount > 0) {
            await persistAdminCredentialsToCloud();
          }
          hydrationDone = true;
          lastStaleSyncCheckAt = Date.now();
          return;
        }

        db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
        try {
          const stmtPlatform = db.prepare(
            'INSERT OR REPLACE INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)'
          );
          for (const r of pgSettings) {
            stmtPlatform.run(r.key, r.value, r.updatedAt);
          }

          const stmtAdminCreds = db.prepare(
            `INSERT OR REPLACE INTO admin_credentials (id, admin_email, password_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`
          );
          for (const r of pgAdminCreds) {
            stmtAdminCreds.run(r.id, r.adminEmail, r.passwordHash, r.createdAt, r.updatedAt);
          }

          const stmtProfiles = db.prepare(
            `INSERT INTO profiles (
              id, username, username_lower, display_name, user_code, bio, avatar_url,
              contact_email, password_hash, account_status, is_private, is_premium,
              premium_updated_at, verification_badge, badge_updated_at, firebase_uid, last_seen_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              username = excluded.username,
              username_lower = excluded.username_lower,
              display_name = excluded.display_name,
              bio = excluded.bio,
              avatar_url = COALESCE(excluded.avatar_url, profiles.avatar_url),
              contact_email = excluded.contact_email,
              password_hash = excluded.password_hash,
              account_status = excluded.account_status,
              is_private = excluded.is_private,
              is_premium = excluded.is_premium,
              premium_updated_at = excluded.premium_updated_at,
              verification_badge = excluded.verification_badge,
              badge_updated_at = excluded.badge_updated_at,
              firebase_uid = COALESCE(excluded.firebase_uid, profiles.firebase_uid),
              last_seen_at = CASE WHEN excluded.last_seen_at > profiles.last_seen_at THEN excluded.last_seen_at ELSE profiles.last_seen_at END,
              updated_at = excluded.updated_at
            WHERE excluded.updated_at >= profiles.updated_at`
          );
          for (const r of pgProfiles) {
            stmtProfiles.run(
              r.id,
              r.username,
              r.usernameLower,
              r.displayName,
              r.userCode,
              r.bio,
              r.avatarUrl ?? null,
              r.contactEmail ?? null,
              r.passwordHash,
              r.accountStatus,
              r.isPrivate,
              r.isPremium,
              r.premiumUpdatedAt ?? null,
              r.verificationBadge,
              r.badgeUpdatedAt ?? null,
              r.firebaseUid ?? null,
              r.lastSeenAt,
              r.createdAt,
              r.updatedAt
            );
          }

        const stmtSettings = db.prepare(
          `INSERT OR IGNORE INTO user_settings (
            user_id, theme, photo_visibility, show_last_seen, show_online_status,
            show_read_receipts, private_account, encrypted_key_backup, key_backup_salt,
            key_backup_iv, chat_lock_pin_hash, vault_key_bundle, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgUserSettings) {
          stmtSettings.run(
            r.userId,
            r.theme,
            r.photoVisibility,
            r.showLastSeen,
            r.showOnlineStatus,
            r.showReadReceipts,
            r.privateAccount,
            r.encryptedKeyBackup ?? null,
            r.keyBackupSalt ?? null,
            r.keyBackupIv ?? null,
            r.chatLockPinHash ?? null,
            r.vaultKeyBundle ?? null,
            r.updatedAt
          );
        }

        const stmtKeys = db.prepare(
          `INSERT OR IGNORE INTO encryption_public_keys (
            id, user_id, public_key_jwk, fingerprint, key_version, created_at, rotated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgPublicKeys) {
          stmtKeys.run(
            r.id,
            r.userId,
            r.publicKeyJwk,
            r.fingerprint,
            r.keyVersion,
            r.createdAt,
            r.rotatedAt ?? null
          );
        }

        const stmtDevices = db.prepare(
          `INSERT OR IGNORE INTO user_devices (
            id, user_id, device_label, user_agent, session_token_hash, expires_at, last_active_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgDevices) {
          stmtDevices.run(
            r.id,
            r.userId,
            r.deviceLabel,
            r.userAgent,
            r.sessionTokenHash ?? null,
            r.expiresAt ?? null,
            r.lastActiveAt,
            r.createdAt
          );
        }

        const stmtInvites = db.prepare(
          `INSERT OR IGNORE INTO user_invites (id, user_id, invite_token, uses_count, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgInvites) {
          stmtInvites.run(r.id, r.userId, r.inviteToken, r.usesCount, r.isActive, r.createdAt);
        }

        const stmtConvs = db.prepare(
          `INSERT OR IGNORE INTO conversations (id, participant_pair_key, disappearing_seconds, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        );
        for (const r of pgConvs) {
          stmtConvs.run(
            r.id,
            r.participantPairKey,
            Number(r.disappearingSeconds || 0),
            r.createdAt,
            r.updatedAt
          );
        }

        const stmtMembers = db.prepare(
          `INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, joined_at, last_read_at)
           VALUES (?, ?, ?, ?, ?)`
        );
        for (const r of pgMembers) {
          stmtMembers.run(r.id, r.conversationId, r.userId, r.joinedAt, r.lastReadAt ?? null);
        }

        const stmtMsgs = db.prepare(
          `INSERT OR IGNORE INTO messages (
            id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
            encryption_version, message_type, reply_to_id, edited_at,
            deleted_for_everyone, deleted_by_users_json, delivered_at, read_at, client_message_id, expires_at, recovery_ciphertext, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgMsgs) {
          stmtMsgs.run(
            r.id,
            r.conversationId,
            r.senderId,
            r.ciphertext,
            r.iv,
            r.senderPublicKey,
            r.encryptionVersion,
            r.messageType,
            r.replyToId ?? null,
            r.editedAt ?? null,
            r.deletedForEveryone,
            r.deletedByUsersJson,
            r.deliveredAt ?? null,
            r.readAt ?? null,
            r.clientMessageId ?? null,
            r.expiresAt ?? null,
            r.recoveryCiphertext ?? null,
            r.createdAt
          );
        }

        const stmtAtt = db.prepare(
          `INSERT INTO attachments (
            id, message_id, conversation_id, uploader_id, storage_path,
            encrypted_meta, encrypted_meta_iv, mime_category, file_size_bytes,
            sha256_ciphertext, b2_file_id, b2_file_name, b2_bucket_id,
            b2_download_url, b2_expires_at, retention_days, storage_provider, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            b2_file_id = COALESCE(excluded.b2_file_id, attachments.b2_file_id),
            b2_file_name = COALESCE(excluded.b2_file_name, attachments.b2_file_name),
            b2_bucket_id = COALESCE(excluded.b2_bucket_id, attachments.b2_bucket_id),
            b2_download_url = COALESCE(excluded.b2_download_url, attachments.b2_download_url),
            b2_expires_at = COALESCE(excluded.b2_expires_at, attachments.b2_expires_at),
            retention_days = COALESCE(excluded.retention_days, attachments.retention_days),
            storage_provider = excluded.storage_provider`
        );
        for (const r of pgAttachments) {
          stmtAtt.run(
            r.id,
            r.messageId,
            r.conversationId,
            r.uploaderId,
            r.storagePath,
            r.encryptedMeta,
            r.encryptedMetaIv,
            r.mimeCategory,
            r.fileSizeBytes,
            r.sha256Ciphertext,
            r.b2FileId ?? null,
            r.b2FileName ?? null,
            r.b2BucketId ?? null,
            r.b2DownloadUrl ?? null,
            r.b2ExpiresAt ?? null,
            r.retentionDays ?? null,
            r.storageProvider || 'local',
            r.createdAt
          );
        }

        const stmtReactions = db.prepare(
          `INSERT OR IGNORE INTO message_reactions (id, message_id, conversation_id, user_id, emoji, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgReactions) {
          stmtReactions.run(r.id, r.messageId, r.conversationId, r.userId, r.emoji, r.createdAt);
        }

        const stmtPins = db.prepare(
          `INSERT OR IGNORE INTO pinned_chats (id, user_id, conversation_id, pinned_at) VALUES (?, ?, ?, ?)`
        );
        for (const r of pgPins) {
          stmtPins.run(r.id, r.userId, r.conversationId, r.pinnedAt);
        }

        const stmtConvPrefs = db.prepare(
          `INSERT OR IGNORE INTO user_conversation_prefs (
            id, user_id, conversation_id, is_archived, is_muted, is_locked,
            is_favorite, lists_json, chat_theme, cleared_before_at, deleted_before_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgConvPrefs) {
          stmtConvPrefs.run(
            r.id,
            r.userId,
            r.conversationId,
            r.isArchived,
            r.isMuted,
            r.isLocked,
            r.isFavorite,
            r.listsJson,
            r.chatTheme,
            r.clearedBeforeAt ?? null,
            r.deletedBeforeAt ?? null,
            r.updatedAt
          );
        }

        const stmtBlocks = db.prepare(
          `INSERT OR IGNORE INTO blocked_users (id, blocker_id, blocked_id, created_at) VALUES (?, ?, ?, ?)`
        );
        for (const r of pgBlocks) {
          stmtBlocks.run(r.id, r.blockerId, r.blockedId, r.createdAt);
        }

        const stmtReports = db.prepare(
          `INSERT OR IGNORE INTO user_reports (
            id, reporter_id, reported_user_id, conversation_id, reason, details,
            voluntary_evidence_text, status, admin_notes, reviewed_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgReports) {
          stmtReports.run(
            r.id,
            r.reporterId,
            r.reportedUserId,
            r.conversationId ?? null,
            r.reason,
            r.details,
            r.voluntaryEvidenceText ?? null,
            r.status,
            r.adminNotes,
            r.reviewedBy ?? null,
            r.createdAt,
            r.updatedAt
          );
        }

        const stmtRoles = db.prepare(
          `INSERT OR IGNORE INTO admin_roles (id, user_id, role, granted_by, created_at) VALUES (?, ?, ?, ?, ?)`
        );
        for (const r of pgRoles) {
          stmtRoles.run(r.id, r.userId, r.role, r.grantedBy ?? null, r.createdAt);
        }

        const stmtCalls = db.prepare(
          `INSERT OR IGNORE INTO call_logs (
            id, conversation_id, caller_id, callee_id, call_type, status,
            signaling_mode, firestore_call_id, offer_sdp, answer_sdp, caller_ice_json, callee_ice_json,
            caller_cleared, callee_cleared, started_at, answered_at, ended_at, duration_seconds, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgCallLogs) {
          stmtCalls.run(
            r.id,
            r.conversationId,
            r.callerId,
            r.calleeId,
            r.callType,
            r.status,
            r.signalingMode,
            r.firestoreCallId ?? null,
            r.offerSdp ?? null,
            r.answerSdp ?? null,
            r.callerIceJson ?? null,
            r.calleeIceJson ?? null,
            Number(r.callerCleared || 0),
            Number(r.calleeCleared || 0),
            r.startedAt,
            r.answeredAt ?? null,
            r.endedAt ?? null,
            r.durationSeconds,
            r.updatedAt
          );
        }

        const stmtPushSubs = db.prepare(
          `INSERT OR IGNORE INTO push_subscriptions (
            id, user_id, endpoint, p256dh, auth, user_agent, device_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of pgPushSubs) {
          stmtPushSubs.run(
            r.id,
            r.userId,
            r.endpoint,
            r.p256dh,
            r.auth,
            r.userAgent,
            r.deviceId ?? null,
            r.createdAt,
            r.updatedAt
          );
        }

        const stmtMikoVoice = db.prepare(
          `INSERT INTO miko_voice_usage (user_id, day, seconds) VALUES (?, ?, ?)
           ON CONFLICT(user_id, day) DO UPDATE SET seconds = MAX(miko_voice_usage.seconds, excluded.seconds)`
        );
        for (const r of pgMikoVoiceUsage) {
          stmtMikoVoice.run(r.userId, r.day, Number(r.seconds || 0));
        }

        const exclusivesCatalogSetting = pgSettings.find((s) => s.key === EXCLUSIVES_CATALOG_KEY);
        if (exclusivesCatalogSetting?.value) {
          try {
            const parsedCatalog = JSON.parse(exclusivesCatalogSetting.value) as Array<{
              id: string;
              shortcode: string;
              name: string;
              category: string;
              keywords: string;
              mimeType: string;
              imageFilename: string;
              sortOrder: number;
              isBeta: number;
              isActive: number;
              version: number;
              createdAt: string;
              updatedAt: string;
            }>;
            if (Array.isArray(parsedCatalog)) {
              const assetMap = new Map<string, string>();
              for (const s of pgSettings) {
                if (s.key.startsWith(EXCLUSIVES_ASSET_PREFIX)) {
                  const assetId = s.key.slice(EXCLUSIVES_ASSET_PREFIX.length);
                  try {
                    const parsedAsset = JSON.parse(s.value) as { imageDataBase64?: string };
                    if (typeof parsedAsset?.imageDataBase64 === 'string') {
                      assetMap.set(assetId, parsedAsset.imageDataBase64);
                    }
                  } catch {
                    // ignore malformed asset row
                  }
                }
              }

              const stmtExclusives = db.prepare(
                `INSERT INTO p2p_exclusive_emojis (
                  id, shortcode, name, category, keywords, mime_type, image_filename,
                  image_data_base64, sort_order, is_beta, is_active, version, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  shortcode = excluded.shortcode,
                  name = excluded.name,
                  category = excluded.category,
                  keywords = excluded.keywords,
                  mime_type = excluded.mime_type,
                  image_filename = excluded.image_filename,
                  image_data_base64 = CASE WHEN length(excluded.image_data_base64) > 0 THEN excluded.image_data_base64 ELSE p2p_exclusive_emojis.image_data_base64 END,
                  sort_order = excluded.sort_order,
                  is_beta = excluded.is_beta,
                  is_active = excluded.is_active,
                  version = CASE WHEN excluded.version > p2p_exclusive_emojis.version THEN excluded.version ELSE p2p_exclusive_emojis.version END,
                  updated_at = excluded.updated_at
                WHERE excluded.updated_at >= p2p_exclusive_emojis.updated_at`
              );

              for (const r of parsedCatalog) {
                if (!r?.id || !r?.shortcode) continue;
                const b64 = assetMap.get(r.id) || '';
                stmtExclusives.run(
                  String(r.id),
                  String(r.shortcode),
                  String(r.name || r.shortcode),
                  String(r.category || 'Brands'),
                  String(r.keywords || ''),
                  String(r.mimeType || 'image/webp'),
                  String(r.imageFilename || ''),
                  b64,
                  Number(r.sortOrder || 0),
                  Number(r.isBeta || 0),
                  Number(r.isActive ?? 1),
                  Number(r.version || 1),
                  String(r.createdAt || new Date().toISOString()),
                  String(r.updatedAt || new Date().toISOString())
                );
                if (b64 && r.imageFilename) {
                  const safeName = path.basename(String(r.imageFilename));
                  const diskPath = path.resolve(EXCLUSIVES_DIR, safeName);
                  if (diskPath.startsWith(EXCLUSIVES_DIR + path.sep) && !fs.existsSync(diskPath)) {
                    try {
                      fs.mkdirSync(EXCLUSIVES_DIR, { recursive: true });
                      fs.writeFileSync(diskPath, Buffer.from(b64, 'base64'));
                    } catch {
                      // non-fatal disk cache hydrate
                    }
                  }
                }
              }
            }
          } catch {
            // ignore malformed catalog setting
          }
        }

          upsertTranslateRowsIntoSqlite({
            codes: pgTranslateCodes,
            claims: pgTranslateClaims,
            cooldowns: pgTranslateCooldowns,
            jobs: pgTranslateJobs,
          });

          db.exec('COMMIT; PRAGMA foreign_keys = ON;');
        } catch (err) {
          db.exec('ROLLBACK; PRAGMA foreign_keys = ON;');
          throw err;
        }

        hydrationDone = true;
        lastStaleSyncCheckAt = Date.now();
        return;
      } catch (err) {
        console.error(`[cloudsql-sync] hydration attempt ${attempt}/${maxAttempts} failed:`, err);
        if (attempt < maxAttempts) {
          await sleepMs(1500 * attempt);
        }
      }
    }
    hydrationInFlight = null;
  })().finally(() => {
    hydrationInFlight = null;
  });

  return hydrationInFlight;
}

async function backfillLocalToCloudSql(): Promise<void> {
  if (!pgDb) return;
  await persistPlatformSettingsToCloud();
  await persistAdminCredentialsToCloud();

  const localProfiles = db.prepare('SELECT id, avatar_url FROM profiles').all() as {
    id: string;
    avatar_url: string | null;
  }[];
  for (const p of localProfiles) {
    await persistProfileToCloud(p.id);
    await persistUserSettingsToCloud(p.id);
    await persistPublicKeyToCloud(p.id);
    await persistInviteToCloud(p.id);
    if (p.avatar_url && p.avatar_url.startsWith('/api/avatars/')) {
      const filename = path.basename(p.avatar_url);
      const localAvatar = path.resolve(AVATARS_DIR, filename);
      if (localAvatar.startsWith(AVATARS_DIR + path.sep) && fs.existsSync(localAvatar)) {
        const ext = path.extname(filename).toLowerCase();
        const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
        await persistAvatarToCloud(filename, p.id, mime, fs.readFileSync(localAvatar));
      }
    }
  }

  const localDevices = db.prepare('SELECT id FROM user_devices').all() as { id: string }[];
  for (const d of localDevices) {
    await persistDeviceToCloud(d.id);
  }

  const localConvs = db.prepare('SELECT id FROM conversations').all() as { id: string }[];
  for (const c of localConvs) {
    await persistConversationToCloud(c.id);
  }

  const localMsgs = db.prepare('SELECT id FROM messages').all() as { id: string }[];
  for (const m of localMsgs) {
    await persistMessageToCloud(m.id);
  }

  const localAtts = db.prepare('SELECT id FROM attachments').all() as {
    id: string;
  }[];
  for (const a of localAtts) {
    await persistAttachmentToCloud(a.id);
  }

  const localReactions = db
    .prepare('SELECT message_id, user_id FROM message_reactions')
    .all() as { message_id: string; user_id: string }[];
  for (const r of localReactions) {
    persistReactionToCloud(r.message_id, r.user_id, false);
  }

  const localPins = db
    .prepare('SELECT user_id, conversation_id FROM pinned_chats')
    .all() as { user_id: string; conversation_id: string }[];
  for (const pin of localPins) {
    persistPinToCloud(pin.user_id, pin.conversation_id, true);
  }

  const localPrefs = db
    .prepare('SELECT user_id, conversation_id FROM user_conversation_prefs')
    .all() as { user_id: string; conversation_id: string }[];
  for (const pref of localPrefs) {
    persistConversationPrefsToCloud(pref.user_id, pref.conversation_id);
  }

  const localBlocks = db
    .prepare('SELECT blocker_id, blocked_id FROM blocked_users')
    .all() as { blocker_id: string; blocked_id: string }[];
  for (const b of localBlocks) {
    persistBlockToCloud(b.blocker_id, b.blocked_id, true);
  }

  const localReports = db.prepare('SELECT id FROM user_reports').all() as { id: string }[];
  for (const rep of localReports) {
    persistReportToCloud(rep.id);
  }

  const localCalls = db.prepare('SELECT id FROM call_logs').all() as { id: string }[];
  for (const c of localCalls) {
    await persistCallLogToCloud(c.id);
  }

  const localPushSubs = db.prepare('SELECT id FROM push_subscriptions').all() as { id: string }[];
  for (const ps of localPushSubs) {
    await persistPushSubscriptionToCloud(ps.id);
  }

  const localExclusives = db.prepare('SELECT id FROM p2p_exclusive_emojis').all() as { id: string }[];
  for (const ex of localExclusives) {
    await persistExclusiveAssetToCloud(ex.id);
  }
  await syncExclusivesCatalogSnapshotToCloud();

  const localTrCodes = db.prepare('SELECT id FROM translate_access_codes').all() as { id: string }[];
  for (const c of localTrCodes) {
    await persistTranslateCodeToCloud(c.id);
  }
  const localTrClaims = db.prepare('SELECT id FROM translate_poop_daily_claims').all() as { id: string }[];
  for (const cl of localTrClaims) {
    await persistTranslateDailyClaimToCloud(cl.id);
  }
  const localTrCooldowns = db.prepare('SELECT id FROM translate_free_cooldowns').all() as { id: string }[];
  for (const cd of localTrCooldowns) {
    await persistTranslateCooldownToCloud(cd.id);
  }
  const localTrJobs = db.prepare('SELECT id FROM translate_jobs').all() as { id: string }[];
  for (const j of localTrJobs) {
    await persistTranslateJobToCloud(j.id);
    const jDir = path.resolve(DATA_DIR, 'translate', 'jobs', path.basename(j.id));
    const origPath = path.resolve(jDir, 'original.epub');
    const cpPath = path.resolve(jDir, 'checkpoint.json');
    const outPath = path.resolve(jDir, 'output.epub');
    const coverPath = path.resolve(jDir, 'cover.bin');
    const coverMimePath = path.resolve(jDir, 'cover.mime');
    await persistTranslateJobFilesToCloud(j.id, {
      originalEpub: fs.existsSync(origPath) ? fs.readFileSync(origPath) : undefined,
      checkpointJson: fs.existsSync(cpPath) ? fs.readFileSync(cpPath, 'utf8') : undefined,
      outputEpub: fs.existsSync(outPath) ? fs.readFileSync(outPath) : undefined,
      coverBin: fs.existsSync(coverPath) ? fs.readFileSync(coverPath) : undefined,
      coverMime: fs.existsSync(coverMimePath) ? fs.readFileSync(coverMimePath, 'utf8').trim() : undefined,
    });
  }
}

function runCloudSyncBg(task: () => Promise<void>): void {
  if (!pgDb) return;
  void task().catch((err) => {
    console.warn('[cloudsql-sync] background write failed:', err instanceof Error ? err.message : err);
  });
}

export async function persistProfileToCloud(userId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM profiles WHERE id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;
  await pgDb
    .insert(profiles)
    .values({
      id: String(r.id),
      username: String(r.username),
      usernameLower: String(r.username_lower),
      displayName: String(r.display_name),
      userCode: String(r.user_code),
      bio: String(r.bio),
      avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
      contactEmail: r.contact_email ? String(r.contact_email) : null,
      passwordHash: String(r.password_hash),
      accountStatus: String(r.account_status),
      isPrivate: Number(r.is_private || 0),
      isPremium: Number(r.is_premium || 0),
      premiumUpdatedAt: r.premium_updated_at ? String(r.premium_updated_at) : null,
      verificationBadge: String(r.verification_badge || 'none'),
      badgeUpdatedAt: r.badge_updated_at ? String(r.badge_updated_at) : null,
      firebaseUid: r.firebase_uid ? String(r.firebase_uid) : null,
      lastSeenAt: String(r.last_seen_at),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })
    .onConflictDoUpdate({
      target: profiles.id,
      set: {
        username: String(r.username),
        usernameLower: String(r.username_lower),
        displayName: String(r.display_name),
        bio: String(r.bio),
        avatarUrl: r.avatar_url ? String(r.avatar_url) : null,
        contactEmail: r.contact_email ? String(r.contact_email) : null,
        passwordHash: String(r.password_hash),
        accountStatus: String(r.account_status),
        isPrivate: Number(r.is_private || 0),
        isPremium: Number(r.is_premium || 0),
        premiumUpdatedAt: r.premium_updated_at ? String(r.premium_updated_at) : null,
        verificationBadge: String(r.verification_badge || 'none'),
        badgeUpdatedAt: r.badge_updated_at ? String(r.badge_updated_at) : null,
        firebaseUid: r.firebase_uid ? String(r.firebase_uid) : null,
        lastSeenAt: String(r.last_seen_at),
        updatedAt: String(r.updated_at),
      },
    });
}

export async function persistUserSettingsToCloud(userId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;
  await pgDb
    .insert(userSettings)
    .values({
      userId: String(r.user_id),
      theme: String(r.theme),
      photoVisibility: String(r.photo_visibility),
      showLastSeen: Number(r.show_last_seen ?? 1),
      showOnlineStatus: Number(r.show_online_status ?? 1),
      showReadReceipts: Number(r.show_read_receipts ?? 1),
      privateAccount: Number(r.private_account ?? 0),
      encryptedKeyBackup: r.encrypted_key_backup ? String(r.encrypted_key_backup) : null,
      keyBackupSalt: r.key_backup_salt ? String(r.key_backup_salt) : null,
      keyBackupIv: r.key_backup_iv ? String(r.key_backup_iv) : null,
      chatLockPinHash: r.chat_lock_pin_hash ? String(r.chat_lock_pin_hash) : null,
      vaultKeyBundle: r.vault_key_bundle ? String(r.vault_key_bundle) : null,
      updatedAt: String(r.updated_at),
    })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: {
        theme: String(r.theme),
        photoVisibility: String(r.photo_visibility),
        showLastSeen: Number(r.show_last_seen ?? 1),
        showOnlineStatus: Number(r.show_online_status ?? 1),
        showReadReceipts: Number(r.show_read_receipts ?? 1),
        privateAccount: Number(r.private_account ?? 0),
        encryptedKeyBackup: r.encrypted_key_backup ? String(r.encrypted_key_backup) : null,
        keyBackupSalt: r.key_backup_salt ? String(r.key_backup_salt) : null,
        keyBackupIv: r.key_backup_iv ? String(r.key_backup_iv) : null,
        chatLockPinHash: r.chat_lock_pin_hash ? String(r.chat_lock_pin_hash) : null,
        vaultKeyBundle: r.vault_key_bundle ? String(r.vault_key_bundle) : null,
        updatedAt: String(r.updated_at),
      },
    });
}

export async function persistPublicKeyToCloud(userId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM encryption_public_keys WHERE user_id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;
  await pgDb
    .insert(encryptionPublicKeys)
    .values({
      id: String(r.id),
      userId: String(r.user_id),
      publicKeyJwk: String(r.public_key_jwk),
      fingerprint: String(r.fingerprint),
      keyVersion: Number(r.key_version || 1),
      createdAt: String(r.created_at),
      rotatedAt: r.rotated_at ? String(r.rotated_at) : null,
    })
    .onConflictDoUpdate({
      target: encryptionPublicKeys.userId,
      set: {
        publicKeyJwk: String(r.public_key_jwk),
        fingerprint: String(r.fingerprint),
        keyVersion: Number(r.key_version || 1),
        rotatedAt: r.rotated_at ? String(r.rotated_at) : null,
      },
    });
}

export async function persistDeviceToCloud(deviceId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM user_devices WHERE id = ?').get(deviceId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;
  await pgDb
    .insert(userDevices)
    .values({
      id: String(r.id),
      userId: String(r.user_id),
      deviceLabel: String(r.device_label),
      userAgent: String(r.user_agent),
      sessionTokenHash: r.session_token_hash ? String(r.session_token_hash) : null,
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      lastActiveAt: String(r.last_active_at),
      createdAt: String(r.created_at),
    })
    .onConflictDoUpdate({
      target: userDevices.id,
      set: {
        sessionTokenHash: r.session_token_hash ? String(r.session_token_hash) : null,
        expiresAt: r.expires_at ? String(r.expires_at) : null,
        lastActiveAt: String(r.last_active_at),
      },
    });
}

export function removeDeviceFromCloud(deviceId: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb.delete(userDevices).where(eq(userDevices.id, deviceId));
  });
}

export async function persistInviteToCloud(userId: string): Promise<void> {
  if (!pgDb) return;
  const rows = db.prepare('SELECT * FROM user_invites WHERE user_id = ?').all(userId) as Record<
    string,
    unknown
  >[];
  for (const r of rows) {
    await pgDb
      .insert(userInvites)
      .values({
        id: String(r.id),
        userId: String(r.user_id),
        inviteToken: String(r.invite_token),
        usesCount: Number(r.uses_count || 0),
        isActive: Number(r.is_active ?? 1),
        createdAt: String(r.created_at),
      })
      .onConflictDoUpdate({
        target: userInvites.id,
        set: {
          usesCount: Number(r.uses_count || 0),
          isActive: Number(r.is_active ?? 1),
        },
      });
  }
}

function isPgForeignKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
  return code === '23503';
}

export async function persistConversationToCloud(conversationId: string): Promise<void> {
  if (!pgDb) return;
  const c = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId) as
    | Record<string, unknown>
    | undefined;
  if (!c) return;
  await pgDb
    .insert(conversations)
    .values({
      id: String(c.id),
      participantPairKey: String(c.participant_pair_key),
      disappearingSeconds: Number(c.disappearing_seconds || 0),
      createdAt: String(c.created_at),
      updatedAt: String(c.updated_at),
    })
    .onConflictDoUpdate({
      target: conversations.id,
      set: {
        disappearingSeconds: Number(c.disappearing_seconds || 0),
        updatedAt: String(c.updated_at),
      },
    });

  const members = db
    .prepare('SELECT * FROM conversation_members WHERE conversation_id = ?')
    .all(conversationId) as Record<string, unknown>[];
  for (const m of members) {
    const upsertMember = () =>
      pgDb!
        .insert(conversationMembers)
        .values({
          id: String(m.id),
          conversationId: String(m.conversation_id),
          userId: String(m.user_id),
          joinedAt: String(m.joined_at),
          lastReadAt: m.last_read_at ? String(m.last_read_at) : null,
        })
        .onConflictDoUpdate({
          target: conversationMembers.id,
          set: {
            lastReadAt: m.last_read_at ? String(m.last_read_at) : null,
          },
        });
    try {
      await upsertMember();
    } catch (err) {
      if (isPgForeignKeyError(err)) {
        await persistProfileToCloud(String(m.user_id));
        await persistPublicKeyToCloud(String(m.user_id)).catch(() => {});
        await upsertMember();
      } else {
        throw err;
      }
    }
  }
}

export async function persistMessageToCloud(messageId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;

  const upsertMessage = () =>
    pgDb!
      .insert(messages)
      .values({
        id: String(r.id),
        conversationId: String(r.conversation_id),
        senderId: String(r.sender_id),
        ciphertext: String(r.ciphertext),
        iv: String(r.iv),
        senderPublicKey: String(r.sender_public_key),
        encryptionVersion: String(r.encryption_version),
        messageType: String(r.message_type),
        replyToId: r.reply_to_id ? String(r.reply_to_id) : null,
        editedAt: r.edited_at ? String(r.edited_at) : null,
        deletedForEveryone: Number(r.deleted_for_everyone || 0),
        deletedByUsersJson: String(r.deleted_by_users_json || '[]'),
        deliveredAt: r.delivered_at ? String(r.delivered_at) : null,
        readAt: r.read_at ? String(r.read_at) : null,
        clientMessageId: r.client_message_id ? String(r.client_message_id) : null,
        expiresAt: r.expires_at ? String(r.expires_at) : null,
        recoveryCiphertext: r.recovery_ciphertext ? String(r.recovery_ciphertext) : null,
        createdAt: String(r.created_at),
      })
      .onConflictDoUpdate({
        target: messages.id,
        set: {
          ciphertext: String(r.ciphertext),
          iv: String(r.iv),
          senderPublicKey: String(r.sender_public_key),
          editedAt: r.edited_at ? String(r.edited_at) : null,
          deletedForEveryone: Number(r.deleted_for_everyone || 0),
          deletedByUsersJson: String(r.deleted_by_users_json || '[]'),
          deliveredAt: r.delivered_at ? String(r.delivered_at) : null,
          readAt: r.read_at ? String(r.read_at) : null,
          expiresAt: r.expires_at ? String(r.expires_at) : null,
          recoveryCiphertext: r.recovery_ciphertext ? String(r.recovery_ciphertext) : null,
        },
      });

  try {
    await upsertMessage();
  } catch (err) {
    if (isPgForeignKeyError(err)) {
      await persistProfileToCloud(String(r.sender_id)).catch(() => {});
      await persistConversationToCloud(String(r.conversation_id)).catch(() => {});
      await upsertMessage();
    } else {
      throw err;
    }
  }

  await pgDb
    .update(conversations)
    .set({ updatedAt: String(r.created_at) })
    .where(eq(conversations.id, String(r.conversation_id)));
}

export function deleteMessagesFromCloud(messageIds: string[]): void {
  if (messageIds.length === 0) return;
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb.delete(messages).where(inArray(messages.id, messageIds));
  });
}

export function persistConversationPrefsToCloud(
  userId: string,
  conversationId: string
): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    const r = db
      .prepare('SELECT * FROM user_conversation_prefs WHERE user_id = ? AND conversation_id = ?')
      .get(userId, conversationId) as Record<string, unknown> | undefined;
    if (!r) return;
    await pgDb
      .insert(userConversationPrefs)
      .values({
        id: String(r.id),
        userId: String(r.user_id),
        conversationId: String(r.conversation_id),
        isArchived: Number(r.is_archived || 0),
        isMuted: Number(r.is_muted || 0),
        isLocked: Number(r.is_locked || 0),
        isFavorite: Number(r.is_favorite || 0),
        listsJson: String(r.lists_json || '[]'),
        chatTheme: String(r.chat_theme || 'default'),
        clearedBeforeAt: r.cleared_before_at ? String(r.cleared_before_at) : null,
        deletedBeforeAt: r.deleted_before_at ? String(r.deleted_before_at) : null,
        updatedAt: String(r.updated_at),
      })
      .onConflictDoUpdate({
        target: [userConversationPrefs.userId, userConversationPrefs.conversationId],
        set: {
          isArchived: Number(r.is_archived || 0),
          isMuted: Number(r.is_muted || 0),
          isLocked: Number(r.is_locked || 0),
          isFavorite: Number(r.is_favorite || 0),
          listsJson: String(r.lists_json || '[]'),
          chatTheme: String(r.chat_theme || 'default'),
          clearedBeforeAt: r.cleared_before_at ? String(r.cleared_before_at) : null,
          deletedBeforeAt: r.deleted_before_at ? String(r.deleted_before_at) : null,
          updatedAt: String(r.updated_at),
        },
      });
  });
}

export function persistConversationReadToCloud(
  conversationId: string,
  userId: string,
  readAt: string | null
): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb
      .update(conversationMembers)
      .set({ lastReadAt: new Date().toISOString() })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, userId)
        )
      );

    if (readAt) {
      await pgDb
        .update(messages)
        .set({
          readAt,
          deliveredAt: sql`COALESCE(${messages.deliveredAt}, ${readAt})`,
        })
        .where(
          and(
            eq(messages.conversationId, conversationId),
            ne(messages.senderId, userId),
            isNull(messages.readAt),
            eq(messages.deletedForEveryone, 0)
          )
        );
    }
  });
}

export function persistReactionToCloud(
  messageId: string,
  userId: string,
  removed = false
): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    if (removed) {
      await pgDb
        .delete(messageReactions)
        .where(
          and(eq(messageReactions.messageId, messageId), eq(messageReactions.userId, userId))
        );
      return;
    }
    const r = db
      .prepare('SELECT * FROM message_reactions WHERE message_id = ? AND user_id = ?')
      .get(messageId, userId) as Record<string, unknown> | undefined;
    if (!r) return;
    await pgDb
      .insert(messageReactions)
      .values({
        id: String(r.id),
        messageId: String(r.message_id),
        conversationId: String(r.conversation_id),
        userId: String(r.user_id),
        emoji: String(r.emoji),
        createdAt: String(r.created_at),
      })
      .onConflictDoUpdate({
        target: [messageReactions.messageId, messageReactions.userId],
        set: {
          emoji: String(r.emoji),
          createdAt: String(r.created_at),
        },
      });
  });
}

export function persistPinToCloud(
  userId: string,
  conversationId: string,
  pinned: boolean
): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    if (!pinned) {
      await pgDb
        .delete(pinnedChats)
        .where(and(eq(pinnedChats.userId, userId), eq(pinnedChats.conversationId, conversationId)));
      return;
    }
    const r = db
      .prepare('SELECT * FROM pinned_chats WHERE user_id = ? AND conversation_id = ?')
      .get(userId, conversationId) as Record<string, unknown> | undefined;
    if (!r) return;
    await pgDb
      .insert(pinnedChats)
      .values({
        id: String(r.id),
        userId: String(r.user_id),
        conversationId: String(r.conversation_id),
        pinnedAt: String(r.pinned_at),
      })
      .onConflictDoNothing();
  });
}

export function persistBlockToCloud(
  blockerId: string,
  blockedId: string,
  blocked: boolean
): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    if (!blocked) {
      await pgDb
        .delete(blockedUsers)
        .where(and(eq(blockedUsers.blockerId, blockerId), eq(blockedUsers.blockedId, blockedId)));
      return;
    }
    const r = db
      .prepare('SELECT * FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?')
      .get(blockerId, blockedId) as Record<string, unknown> | undefined;
    if (!r) return;
    await pgDb
      .insert(blockedUsers)
      .values({
        id: String(r.id),
        blockerId: String(r.blocker_id),
        blockedId: String(r.blocked_id),
        createdAt: String(r.created_at),
      })
      .onConflictDoNothing();
  });
}

export function persistReportToCloud(reportId: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    const r = db.prepare('SELECT * FROM user_reports WHERE id = ?').get(reportId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return;
    await pgDb
      .insert(userReports)
      .values({
        id: String(r.id),
        reporterId: String(r.reporter_id),
        reportedUserId: String(r.reported_user_id),
        conversationId: r.conversation_id ? String(r.conversation_id) : null,
        reason: String(r.reason),
        details: String(r.details),
        voluntaryEvidenceText: r.voluntary_evidence_text
          ? String(r.voluntary_evidence_text)
          : null,
        status: String(r.status),
        adminNotes: String(r.admin_notes),
        reviewedBy: r.reviewed_by ? String(r.reviewed_by) : null,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      })
      .onConflictDoUpdate({
        target: userReports.id,
        set: {
          status: String(r.status),
          adminNotes: String(r.admin_notes),
          updatedAt: String(r.updated_at),
        },
      });
  });
}

export async function persistAvatarToCloud(
  filename: string,
  userId: string,
  mimeType: string,
  buffer: Buffer
): Promise<void> {
  if (!pgDb) return;
  await pgDb
    .insert(avatarBlobs)
    .values({
      filename,
      userId,
      mimeType,
      dataBase64: buffer.toString('base64'),
      createdAt: new Date().toISOString(),
    })
    .onConflictDoUpdate({
      target: avatarBlobs.filename,
      set: {
        dataBase64: buffer.toString('base64'),
      },
    });
}

export async function restoreAvatarFromCloud(
  filename: string,
  targetPath: string
): Promise<boolean> {
  if (!pgDb) return false;
  try {
    const rows = await pgDb
      .select()
      .from(avatarBlobs)
      .where(eq(avatarBlobs.filename, filename));
    const blob = rows[0];
    if (!blob) return false;
    fs.mkdirSync(AVATARS_DIR, { recursive: true });
    fs.writeFileSync(targetPath, Buffer.from(blob.dataBase64, 'base64'));
    return true;
  } catch {
    return false;
  }
}

const EXCLUSIVES_CATALOG_KEY = 'p2p_exclusives_catalog_v1';
const EXCLUSIVES_ASSET_PREFIX = 'p2p_exclusive_asset:';

async function syncExclusivesCatalogSnapshotToCloud(): Promise<void> {
  if (!pgDb) return;
  const rows = db
    .prepare(
      `SELECT id, shortcode, name, category, keywords, mime_type, image_filename,
              sort_order, is_beta, is_active, version, created_at, updated_at
       FROM p2p_exclusive_emojis
       ORDER BY sort_order ASC, created_at ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const snapshot = rows.map((r) => ({
    id: String(r.id),
    shortcode: String(r.shortcode),
    name: String(r.name),
    category: String(r.category || 'Brands'),
    keywords: String(r.keywords || ''),
    mimeType: String(r.mime_type || 'image/webp'),
    imageFilename: String(r.image_filename || ''),
    sortOrder: Number(r.sort_order || 0),
    isBeta: Number(r.is_beta || 0),
    isActive: Number(r.is_active ?? 1),
    version: Number(r.version || 1),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));

  const now = new Date().toISOString();
  await pgDb
    .insert(platformSettings)
    .values({
      key: EXCLUSIVES_CATALOG_KEY,
      value: JSON.stringify(snapshot),
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: platformSettings.key,
      set: {
        value: JSON.stringify(snapshot),
        updatedAt: now,
      },
    });
}

async function persistExclusiveAssetToCloud(id: string): Promise<void> {
  if (!pgDb) return;
  const r = db
    .prepare(
      'SELECT id, mime_type, image_filename, image_data_base64, version, updated_at FROM p2p_exclusive_emojis WHERE id = ?'
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!r) return;

  const key = `${EXCLUSIVES_ASSET_PREFIX}${id}`;
  const payload = JSON.stringify({
    mimeType: String(r.mime_type || 'image/webp'),
    imageFilename: String(r.image_filename || ''),
    imageDataBase64: String(r.image_data_base64 || ''),
    version: Number(r.version || 1),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  });
  const now = new Date().toISOString();
  await pgDb
    .insert(platformSettings)
    .values({
      key,
      value: payload,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: platformSettings.key,
      set: {
        value: payload,
        updatedAt: now,
      },
    });
}

export async function persistExclusiveToCloud(id: string): Promise<void> {
  if (!pgDb) return;
  await persistExclusiveAssetToCloud(id);
  await syncExclusivesCatalogSnapshotToCloud();
}

export function syncExclusiveToCloudBg(id: string): void {
  runCloudSyncBg(() => persistExclusiveToCloud(id));
}

export function syncExclusivesCatalogToCloudBg(): void {
  runCloudSyncBg(() => syncExclusivesCatalogSnapshotToCloud());
}

export function deleteExclusiveFromCloudBg(id: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb.delete(platformSettings).where(eq(platformSettings.key, `${EXCLUSIVES_ASSET_PREFIX}${id}`));
    await syncExclusivesCatalogSnapshotToCloud();
  });
}

export async function persistAttachmentToCloud(
  attachmentId: string,
  _localPath?: string
): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;

  await pgDb
    .insert(attachments)
    .values({
      id: String(r.id),
      messageId: String(r.message_id),
      conversationId: String(r.conversation_id),
      uploaderId: String(r.uploader_id),
      storagePath: String(r.storage_path),
      encryptedMeta: String(r.encrypted_meta),
      encryptedMetaIv: String(r.encrypted_meta_iv),
      mimeCategory: String(r.mime_category),
      fileSizeBytes: Number(r.file_size_bytes),
      sha256Ciphertext: String(r.sha256_ciphertext),
      b2FileId: r.b2_file_id ? String(r.b2_file_id) : null,
      b2FileName: r.b2_file_name ? String(r.b2_file_name) : null,
      b2BucketId: r.b2_bucket_id ? String(r.b2_bucket_id) : null,
      b2DownloadUrl: r.b2_download_url ? String(r.b2_download_url) : null,
      b2ExpiresAt: r.b2_expires_at ? String(r.b2_expires_at) : null,
      retentionDays:
        r.retention_days !== null && r.retention_days !== undefined
          ? Number(r.retention_days)
          : null,
      storageProvider: String(r.storage_provider || 'local'),
      createdAt: String(r.created_at),
    })
    .onConflictDoUpdate({
      target: attachments.id,
      set: {
        b2FileId: r.b2_file_id ? String(r.b2_file_id) : null,
        b2FileName: r.b2_file_name ? String(r.b2_file_name) : null,
        b2BucketId: r.b2_bucket_id ? String(r.b2_bucket_id) : null,
        b2DownloadUrl: r.b2_download_url ? String(r.b2_download_url) : null,
        b2ExpiresAt: r.b2_expires_at ? String(r.b2_expires_at) : null,
        retentionDays:
          r.retention_days !== null && r.retention_days !== undefined
            ? Number(r.retention_days)
            : null,
        storageProvider: String(r.storage_provider || 'local'),
      },
    });
}

export async function restoreAttachmentFromCloud(
  _attachmentId: string,
  _targetPath: string
): Promise<boolean> {
  // Large media blobs are stored in Backblaze B2, not Cloud SQL attachment_blobs.
  return false;
}

export function removeAttachmentFromCloud(attachmentId: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb.delete(attachments).where(eq(attachments.id, attachmentId));
  });
}

export async function persistPlatformSettingsToCloud(): Promise<void> {
  if (!pgDb) return;
  const rows = db
    .prepare('SELECT key, value, updated_at FROM platform_settings')
    .all() as { key: string; value: string; updated_at: string }[];
  for (const r of rows) {
    await pgDb
      .insert(platformSettings)
      .values({
        key: r.key,
        value: r.value,
        updatedAt: r.updated_at,
      })
      .onConflictDoUpdate({
        target: platformSettings.key,
        set: {
          value: r.value,
          updatedAt: r.updated_at,
        },
      });
  }
}

export async function deletePlatformSettingFromCloud(key: string): Promise<void> {
  if (!pgDb || !key) return;
  await pgDb.delete(platformSettings).where(eq(platformSettings.key, key));
}

export async function persistSessionSecretToCloud(secret: string): Promise<void> {
  if (!pgDb) return;
  const now = new Date().toISOString();
  await pgDb
    .insert(platformSettings)
    .values({
      key: 'internal_session_secret',
      value: secret,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: platformSettings.key,
      set: {
        value: secret,
        updatedAt: now,
      },
    });
}

export async function persistAdminCredentialsToCloud(): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM admin_credentials WHERE id = 1').get() as
    | { id: number; admin_email: string; password_hash: string; created_at: string; updated_at: string }
    | undefined;
  if (!r) return;
  await pgDb
    .insert(adminCredentials)
    .values({
      id: r.id,
      adminEmail: r.admin_email,
      passwordHash: r.password_hash,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })
    .onConflictDoUpdate({
      target: adminCredentials.id,
      set: {
        adminEmail: r.admin_email,
        passwordHash: r.password_hash,
        updatedAt: r.updated_at,
      },
    });
}

export function persistStorageErrorToCloud(errorId: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    const r = db.prepare('SELECT * FROM storage_errors WHERE id = ?').get(errorId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return;
    await pgDb
      .insert(storageErrors)
      .values({
        id: String(r.id),
        userId: r.user_id ? String(r.user_id) : null,
        username: r.username ? String(r.username) : null,
        conversationId: r.conversation_id ? String(r.conversation_id) : null,
        errorCode: String(r.error_code),
        errorMessage: String(r.error_message),
        fileName: r.file_name ? String(r.file_name) : null,
        attemptedBytes:
          r.attempted_bytes !== null && r.attempted_bytes !== undefined
            ? Number(r.attempted_bytes)
            : null,
        createdAt: String(r.created_at),
      })
      .onConflictDoNothing();
  });
}

export function clearStorageErrorsInCloud(): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb.delete(storageErrors);
  });
}

export async function persistCallLogToCloud(callId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM call_logs WHERE id = ?').get(callId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;

  await pgDb
    .insert(callLogs)
    .values({
      id: String(r.id),
      conversationId: String(r.conversation_id),
      callerId: String(r.caller_id),
      calleeId: String(r.callee_id),
      callType: String(r.call_type || 'audio'),
      status: String(r.status),
      signalingMode: String(r.signaling_mode || 'firestore'),
      firestoreCallId: r.firestore_call_id ? String(r.firestore_call_id) : null,
      offerSdp: r.offer_sdp ? String(r.offer_sdp) : null,
      answerSdp: r.answer_sdp ? String(r.answer_sdp) : null,
      callerIceJson: r.caller_ice_json ? String(r.caller_ice_json) : null,
      calleeIceJson: r.callee_ice_json ? String(r.callee_ice_json) : null,
      callerCleared: Number(r.caller_cleared || 0),
      calleeCleared: Number(r.callee_cleared || 0),
      startedAt: String(r.started_at),
      answeredAt: r.answered_at ? String(r.answered_at) : null,
      endedAt: r.ended_at ? String(r.ended_at) : null,
      durationSeconds: Number(r.duration_seconds || 0),
      updatedAt: String(r.updated_at),
    })
    .onConflictDoUpdate({
      target: callLogs.id,
      set: {
        status: String(r.status),
        signalingMode: String(r.signaling_mode || 'firestore'),
        firestoreCallId: r.firestore_call_id ? String(r.firestore_call_id) : null,
        offerSdp: r.offer_sdp ? String(r.offer_sdp) : null,
        answerSdp: r.answer_sdp ? String(r.answer_sdp) : null,
        callerIceJson: r.caller_ice_json ? String(r.caller_ice_json) : null,
        calleeIceJson: r.callee_ice_json ? String(r.callee_ice_json) : null,
        callerCleared: Number(r.caller_cleared || 0),
        calleeCleared: Number(r.callee_cleared || 0),
        answeredAt: r.answered_at ? String(r.answered_at) : null,
        endedAt: r.ended_at ? String(r.ended_at) : null,
        durationSeconds: Number(r.duration_seconds || 0),
        updatedAt: String(r.updated_at),
      },
    });
}

export async function persistPushSubscriptionToCloud(subId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM push_subscriptions WHERE id = ?').get(subId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;
  await pgDb
    .insert(pushSubscriptions)
    .values({
      id: String(r.id),
      userId: String(r.user_id),
      endpoint: String(r.endpoint),
      p256dh: String(r.p256dh),
      auth: String(r.auth),
      userAgent: String(r.user_agent || ''),
      deviceId: r.device_id ? String(r.device_id) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId: String(r.user_id),
        p256dh: String(r.p256dh),
        auth: String(r.auth),
        userAgent: String(r.user_agent || ''),
        deviceId: r.device_id ? String(r.device_id) : null,
        updatedAt: String(r.updated_at),
      },
    });
}

export function removePushSubscriptionFromCloudByEndpoint(endpoint: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  });
}

export function removePushSubscriptionsForDeviceFromCloud(userId: string, deviceId: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.deviceId, deviceId)));
  });
}

export async function deleteProfileFromCloud(userId: string): Promise<void> {
  if (!pgDb) return;
  await pgDb.delete(profiles).where(eq(profiles.id, userId));
  // Clean up any orphaned conversations that have 0 remaining members
  const emptyConvs = await pgDb
    .select({ id: conversations.id })
    .from(conversations)
    .leftJoin(conversationMembers, eq(conversationMembers.conversationId, conversations.id))
    .where(isNull(conversationMembers.id));
  for (const c of emptyConvs) {
    await pgDb.delete(conversations).where(eq(conversations.id, c.id));
  }
}

async function hydrateSingleUserBundleFromPgRow(
  p: typeof profiles.$inferSelect
): Promise<boolean> {
  if (!pgDb) return false;

  const [pgUserSettings, pgPublicKeys, pgDevices, pgInvites, pgMembers] = await Promise.all([
    pgDb.select().from(userSettings).where(eq(userSettings.userId, p.id)),
    pgDb.select().from(encryptionPublicKeys).where(eq(encryptionPublicKeys.userId, p.id)),
    pgDb.select().from(userDevices).where(eq(userDevices.userId, p.id)),
    pgDb.select().from(userInvites).where(eq(userInvites.userId, p.id)),
    pgDb.select().from(conversationMembers).where(eq(conversationMembers.userId, p.id)),
  ]);

  const convIds = Array.from(new Set(pgMembers.map((m) => m.conversationId)));

  const [
    pgConvs,
    pgAllMembers,
    pgMsgs,
    pgAttachments,
    pgReactions,
    pgPins,
    pgConvPrefs,
    pgCallLogs,
    pgBlocks,
    pgPushSubs,
    pgUserTrCodes,
    pgUserTrClaims,
    pgUserTrCooldowns,
    pgUserTrJobs,
  ] = await Promise.all([
    convIds.length > 0
      ? pgDb.select().from(conversations).where(inArray(conversations.id, convIds))
      : Promise.resolve([]),
    convIds.length > 0
      ? pgDb.select().from(conversationMembers).where(inArray(conversationMembers.conversationId, convIds))
      : Promise.resolve([]),
    convIds.length > 0
      ? pgDb.select().from(messages).where(inArray(messages.conversationId, convIds))
      : Promise.resolve([]),
    convIds.length > 0
      ? pgDb.select().from(attachments).where(inArray(attachments.conversationId, convIds))
      : Promise.resolve([]),
    convIds.length > 0
      ? pgDb.select().from(messageReactions).where(inArray(messageReactions.conversationId, convIds))
      : Promise.resolve([]),
    pgDb.select().from(pinnedChats).where(eq(pinnedChats.userId, p.id)),
    pgDb.select().from(userConversationPrefs).where(eq(userConversationPrefs.userId, p.id)),
    pgDb
      .select()
      .from(callLogs)
      .where(or(eq(callLogs.callerId, p.id), eq(callLogs.calleeId, p.id))),
    pgDb
      .select()
      .from(blockedUsers)
      .where(or(eq(blockedUsers.blockerId, p.id), eq(blockedUsers.blockedId, p.id))),
    pgDb.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, p.id)),
    pgDb
      .select()
      .from(translateAccessCodes)
      .where(or(eq(translateAccessCodes.assignedUserId, p.id), eq(translateAccessCodes.redeemedByUserId, p.id))),
    pgDb.select().from(translatePoopDailyClaims).where(eq(translatePoopDailyClaims.userId, p.id)),
    pgDb.select().from(translateFreeCooldowns).where(eq(translateFreeCooldowns.userId, p.id)),
    pgDb.select().from(translateJobs).where(eq(translateJobs.ownerUserId, p.id)),
  ]);

  const peerIds = Array.from(
    new Set(pgAllMembers.map((m) => m.userId).filter((uid) => uid !== p.id))
  );
  const [pgPeerProfiles, pgPeerSettings, pgPeerKeys] = await Promise.all([
    peerIds.length > 0
      ? pgDb.select().from(profiles).where(inArray(profiles.id, peerIds))
      : Promise.resolve([]),
    peerIds.length > 0
      ? pgDb.select().from(userSettings).where(inArray(userSettings.userId, peerIds))
      : Promise.resolve([]),
    peerIds.length > 0
      ? pgDb.select().from(encryptionPublicKeys).where(inArray(encryptionPublicKeys.userId, peerIds))
      : Promise.resolve([]),
  ]);

  db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
  try {
    const stmtProfiles = db.prepare(
      `INSERT INTO profiles (
        id, username, username_lower, display_name, user_code, bio, avatar_url,
        contact_email, password_hash, account_status, is_private, is_premium,
        premium_updated_at, verification_badge, badge_updated_at, firebase_uid, last_seen_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        username = excluded.username,
        username_lower = excluded.username_lower,
        display_name = excluded.display_name,
        bio = excluded.bio,
        avatar_url = COALESCE(excluded.avatar_url, profiles.avatar_url),
        contact_email = excluded.contact_email,
        password_hash = excluded.password_hash,
        account_status = excluded.account_status,
        is_private = excluded.is_private,
        is_premium = excluded.is_premium,
        premium_updated_at = excluded.premium_updated_at,
        verification_badge = excluded.verification_badge,
        badge_updated_at = excluded.badge_updated_at,
        firebase_uid = COALESCE(excluded.firebase_uid, profiles.firebase_uid),
        last_seen_at = CASE WHEN excluded.last_seen_at > profiles.last_seen_at THEN excluded.last_seen_at ELSE profiles.last_seen_at END,
        updated_at = excluded.updated_at`
    );

    for (const prof of [p, ...pgPeerProfiles]) {
      stmtProfiles.run(
        prof.id,
        prof.username,
        prof.usernameLower,
        prof.displayName,
        prof.userCode,
        prof.bio,
        prof.avatarUrl ?? null,
        prof.contactEmail ?? null,
        prof.passwordHash,
        prof.accountStatus,
        prof.isPrivate,
        prof.isPremium,
        prof.premiumUpdatedAt ?? null,
        prof.verificationBadge,
        prof.badgeUpdatedAt ?? null,
        prof.firebaseUid ?? null,
        prof.lastSeenAt,
        prof.createdAt,
        prof.updatedAt
      );
    }

    const stmtSettings = db.prepare(
      `INSERT INTO user_settings (
        user_id, theme, photo_visibility, show_last_seen, show_online_status,
        show_read_receipts, private_account, encrypted_key_backup, key_backup_salt,
        key_backup_iv, chat_lock_pin_hash, vault_key_bundle, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        theme = excluded.theme,
        photo_visibility = excluded.photo_visibility,
        show_last_seen = excluded.show_last_seen,
        show_online_status = excluded.show_online_status,
        show_read_receipts = excluded.show_read_receipts,
        private_account = excluded.private_account,
        encrypted_key_backup = COALESCE(excluded.encrypted_key_backup, user_settings.encrypted_key_backup),
        key_backup_salt = COALESCE(excluded.key_backup_salt, user_settings.key_backup_salt),
        key_backup_iv = COALESCE(excluded.key_backup_iv, user_settings.key_backup_iv),
        chat_lock_pin_hash = COALESCE(excluded.chat_lock_pin_hash, user_settings.chat_lock_pin_hash),
        vault_key_bundle = COALESCE(excluded.vault_key_bundle, user_settings.vault_key_bundle),
        updated_at = excluded.updated_at`
    );
    for (const r of [...pgUserSettings, ...pgPeerSettings]) {
      stmtSettings.run(
        r.userId,
        r.theme,
        r.photoVisibility,
        r.showLastSeen,
        r.showOnlineStatus,
        r.showReadReceipts,
        r.privateAccount,
        r.encryptedKeyBackup ?? null,
        r.keyBackupSalt ?? null,
        r.keyBackupIv ?? null,
        r.chatLockPinHash ?? null,
        r.vaultKeyBundle ?? null,
        r.updatedAt
      );
    }

    const stmtKeys = db.prepare(
      `INSERT OR IGNORE INTO encryption_public_keys (
        id, user_id, public_key_jwk, fingerprint, key_version, created_at, rotated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of [...pgPublicKeys, ...pgPeerKeys]) {
      stmtKeys.run(r.id, r.userId, r.publicKeyJwk, r.fingerprint, r.keyVersion, r.createdAt, r.rotatedAt ?? null);
    }

    const stmtDevices = db.prepare(
      `INSERT OR IGNORE INTO user_devices (
        id, user_id, device_label, user_agent, session_token_hash, expires_at, last_active_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of pgDevices) {
      stmtDevices.run(
        r.id,
        r.userId,
        r.deviceLabel,
        r.userAgent,
        r.sessionTokenHash ?? null,
        r.expiresAt ?? null,
        r.lastActiveAt,
        r.createdAt
      );
    }

    const stmtInvites = db.prepare(
      `INSERT OR IGNORE INTO user_invites (id, user_id, invite_token, uses_count, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const r of pgInvites) {
      stmtInvites.run(r.id, r.userId, r.inviteToken, r.usesCount, r.isActive, r.createdAt);
    }

    const stmtConvs = db.prepare(
      `INSERT OR IGNORE INTO conversations (id, participant_pair_key, disappearing_seconds, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const r of pgConvs) {
      stmtConvs.run(r.id, r.participantPairKey, Number(r.disappearingSeconds || 0), r.createdAt, r.updatedAt);
    }

    const stmtMembers = db.prepare(
      `INSERT OR IGNORE INTO conversation_members (id, conversation_id, user_id, joined_at, last_read_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const r of pgAllMembers) {
      stmtMembers.run(r.id, r.conversationId, r.userId, r.joinedAt, r.lastReadAt ?? null);
    }

    const stmtMsgs = db.prepare(
      `INSERT OR IGNORE INTO messages (
        id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
        encryption_version, message_type, reply_to_id, edited_at,
        deleted_for_everyone, deleted_by_users_json, delivered_at, read_at, client_message_id, expires_at, recovery_ciphertext, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of pgMsgs) {
      stmtMsgs.run(
        r.id,
        r.conversationId,
        r.senderId,
        r.ciphertext,
        r.iv,
        r.senderPublicKey,
        r.encryptionVersion,
        r.messageType,
        r.replyToId ?? null,
        r.editedAt ?? null,
        r.deletedForEveryone,
        r.deletedByUsersJson,
        r.deliveredAt ?? null,
        r.readAt ?? null,
        r.clientMessageId ?? null,
        r.expiresAt ?? null,
        r.recoveryCiphertext ?? null,
        r.createdAt
      );
    }

    const stmtAtt = db.prepare(
      `INSERT INTO attachments (
        id, message_id, conversation_id, uploader_id, storage_path,
        encrypted_meta, encrypted_meta_iv, mime_category, file_size_bytes,
        sha256_ciphertext, b2_file_id, b2_file_name, b2_bucket_id,
        b2_download_url, b2_expires_at, retention_days, storage_provider, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        b2_file_id = COALESCE(excluded.b2_file_id, attachments.b2_file_id),
        b2_file_name = COALESCE(excluded.b2_file_name, attachments.b2_file_name),
        b2_bucket_id = COALESCE(excluded.b2_bucket_id, attachments.b2_bucket_id),
        b2_download_url = COALESCE(excluded.b2_download_url, attachments.b2_download_url),
        b2_expires_at = COALESCE(excluded.b2_expires_at, attachments.b2_expires_at),
        retention_days = COALESCE(excluded.retention_days, attachments.retention_days),
        storage_provider = excluded.storage_provider`
    );
    for (const r of pgAttachments) {
      stmtAtt.run(
        r.id,
        r.messageId,
        r.conversationId,
        r.uploaderId,
        r.storagePath,
        r.encryptedMeta,
        r.encryptedMetaIv,
        r.mimeCategory,
        r.fileSizeBytes,
        r.sha256Ciphertext,
        r.b2FileId ?? null,
        r.b2FileName ?? null,
        r.b2BucketId ?? null,
        r.b2DownloadUrl ?? null,
        r.b2ExpiresAt ?? null,
        r.retentionDays ?? null,
        r.storageProvider || 'local',
        r.createdAt
      );
    }

    const stmtReactions = db.prepare(
      `INSERT OR IGNORE INTO message_reactions (id, message_id, conversation_id, user_id, emoji, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const r of pgReactions) {
      stmtReactions.run(r.id, r.messageId, r.conversationId, r.userId, r.emoji, r.createdAt);
    }

    const stmtPins = db.prepare(
      `INSERT OR IGNORE INTO pinned_chats (id, user_id, conversation_id, pinned_at) VALUES (?, ?, ?, ?)`
    );
    for (const r of pgPins) {
      stmtPins.run(r.id, r.userId, r.conversationId, r.pinnedAt);
    }

    const stmtConvPrefs = db.prepare(
      `INSERT OR IGNORE INTO user_conversation_prefs (
        id, user_id, conversation_id, is_archived, is_muted, is_locked,
        is_favorite, lists_json, chat_theme, cleared_before_at, deleted_before_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of pgConvPrefs) {
      stmtConvPrefs.run(
        r.id,
        r.userId,
        r.conversationId,
        r.isArchived,
        r.isMuted,
        r.isLocked,
        r.isFavorite,
        r.listsJson,
        r.chatTheme,
        r.clearedBeforeAt ?? null,
        r.deletedBeforeAt ?? null,
        r.updatedAt
      );
    }

    const stmtBlocks = db.prepare(
      `INSERT OR IGNORE INTO blocked_users (id, blocker_id, blocked_id, created_at) VALUES (?, ?, ?, ?)`
    );
    for (const r of pgBlocks) {
      stmtBlocks.run(r.id, r.blockerId, r.blockedId, r.createdAt);
    }

    const stmtCalls = db.prepare(
      `INSERT OR IGNORE INTO call_logs (
        id, conversation_id, caller_id, callee_id, call_type, status,
        signaling_mode, firestore_call_id, offer_sdp, answer_sdp, caller_ice_json, callee_ice_json,
        caller_cleared, callee_cleared, started_at, answered_at, ended_at, duration_seconds, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of pgCallLogs) {
      stmtCalls.run(
        r.id,
        r.conversationId,
        r.callerId,
        r.calleeId,
        r.callType,
        r.status,
        r.signalingMode,
        r.firestoreCallId ?? null,
        r.offerSdp ?? null,
        r.answerSdp ?? null,
        r.callerIceJson ?? null,
        r.calleeIceJson ?? null,
        Number(r.callerCleared || 0),
        Number(r.calleeCleared || 0),
        r.startedAt,
        r.answeredAt ?? null,
        r.endedAt ?? null,
        r.durationSeconds,
        r.updatedAt
      );
    }

    const stmtPushSubs = db.prepare(
      `INSERT OR IGNORE INTO push_subscriptions (
        id, user_id, endpoint, p256dh, auth, user_agent, device_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of pgPushSubs) {
      stmtPushSubs.run(
        r.id,
        r.userId,
        r.endpoint,
        r.p256dh,
        r.auth,
        r.userAgent,
        r.deviceId ?? null,
        r.createdAt,
        r.updatedAt
      );
    }

    upsertTranslateRowsIntoSqlite({
      codes: pgUserTrCodes,
      claims: pgUserTrClaims,
      cooldowns: pgUserTrCooldowns,
      jobs: pgUserTrJobs,
    });

    db.exec('COMMIT; PRAGMA foreign_keys = ON;');
    return true;
  } catch (err) {
    db.exec('ROLLBACK; PRAGMA foreign_keys = ON;');
    throw err;
  }
}

export async function syncProfileFromCloudByUsername(usernameLower: string): Promise<boolean> {
  if (!pgDb) return false;
  try {
    const rows = await pgDb
      .select()
      .from(profiles)
      .where(eq(profiles.usernameLower, usernameLower))
      .limit(1);
    if (!rows[0]) return false;
    return await hydrateSingleUserBundleFromPgRow(rows[0]);
  } catch (err) {
    console.warn('[cloudsql-sync] username lookup fallback warning:', err instanceof Error ? err.message : err);
    return false;
  }
}

export async function syncProfileFromCloudById(userId: string): Promise<boolean> {
  if (!pgDb) return false;
  try {
    const rows = await pgDb.select().from(profiles).where(eq(profiles.id, userId)).limit(1);
    if (!rows[0]) return false;
    return await hydrateSingleUserBundleFromPgRow(rows[0]);
  } catch (err) {
    console.warn('[cloudsql-sync] userId lookup fallback warning:', err instanceof Error ? err.message : err);
    return false;
  }
}

export async function syncDeviceAndUserFromCloudByDeviceId(deviceId: string): Promise<boolean> {
  if (!pgDb) return false;
  try {
    const devs = await pgDb
      .select()
      .from(userDevices)
      .where(eq(userDevices.id, deviceId))
      .limit(1);
    if (!devs[0]) return false;
    const d = devs[0];
    const ok = await syncProfileFromCloudById(d.userId);
    db.prepare(
      `INSERT INTO user_devices (
        id, user_id, device_label, user_agent, session_token_hash, expires_at, last_active_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        session_token_hash = COALESCE(excluded.session_token_hash, user_devices.session_token_hash),
        expires_at = COALESCE(excluded.expires_at, user_devices.expires_at),
        last_active_at = CASE WHEN excluded.last_active_at > user_devices.last_active_at THEN excluded.last_active_at ELSE user_devices.last_active_at END`
    ).run(
      d.id,
      d.userId,
      d.deviceLabel,
      d.userAgent,
      d.sessionTokenHash ?? null,
      d.expiresAt ?? null,
      d.lastActiveAt,
      d.createdAt
    );
    return ok;
  } catch (err) {
    console.warn('[cloudsql-sync] device lookup fallback warning:', err instanceof Error ? err.message : err);
    return false;
  }
}

export async function syncMissingProfilesFromCloudIfStale(force = false): Promise<void> {
  if (!pgDb) return;
  const now = Date.now();
  if (!force && hydrationDone && now - lastStaleSyncCheckAt < 15000) {
    return;
  }
  lastStaleSyncCheckAt = now;
  try {
    await ensureCloudSqlHydrated(force);
  } catch {
    // Non-blocking fallback
  }
}

// ============================================================================
// AI TRANSLATE CLOUD SQL SYNC & ARTIFACT PERSISTENCE
// ============================================================================

function upsertTranslateRowsIntoSqlite(bundle: {
  codes: Array<typeof translateAccessCodes.$inferSelect>;
  claims: Array<typeof translatePoopDailyClaims.$inferSelect>;
  cooldowns: Array<typeof translateFreeCooldowns.$inferSelect>;
  jobs: Array<typeof translateJobs.$inferSelect>;
}): void {
  if (bundle.codes.length > 0) {
    const stmtCodes = db.prepare(
      `INSERT INTO translate_access_codes (
        id, code, tier, duration_minutes, label, status,
        redeemed_by_device_hash, redeemed_at, expires_at,
        assigned_user_id, redeemed_by_user_id, redeemed_ip_hash,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        tier = excluded.tier,
        duration_minutes = excluded.duration_minutes,
        label = excluded.label,
        status = excluded.status,
        redeemed_by_device_hash = COALESCE(excluded.redeemed_by_device_hash, translate_access_codes.redeemed_by_device_hash),
        redeemed_at = COALESCE(excluded.redeemed_at, translate_access_codes.redeemed_at),
        expires_at = COALESCE(excluded.expires_at, translate_access_codes.expires_at),
        assigned_user_id = COALESCE(excluded.assigned_user_id, translate_access_codes.assigned_user_id),
        redeemed_by_user_id = COALESCE(excluded.redeemed_by_user_id, translate_access_codes.redeemed_by_user_id),
        redeemed_ip_hash = COALESCE(excluded.redeemed_ip_hash, translate_access_codes.redeemed_ip_hash),
        updated_at = excluded.updated_at
      WHERE excluded.updated_at >= translate_access_codes.updated_at`
    );
    for (const r of bundle.codes) {
      stmtCodes.run(
        r.id,
        r.code,
        r.tier,
        Number(r.durationMinutes || 10),
        r.label || '',
        r.status || 'live',
        r.redeemedByDeviceHash ?? null,
        r.redeemedAt ?? null,
        r.expiresAt ?? null,
        r.assignedUserId ?? null,
        r.redeemedByUserId ?? null,
        r.redeemedIpHash ?? null,
        r.createdAt,
        r.updatedAt
      );
    }
  }

  if (bundle.claims.length > 0) {
    const stmtClaims = db.prepare(
      `INSERT OR REPLACE INTO translate_poop_daily_claims (
        id, user_id, claim_day, code_id, code, duration_minutes, is_premium_at_claim,
        device_hash, ip_hash, redeemed_at, cooldown_until, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of bundle.claims) {
      stmtClaims.run(
        r.id,
        r.userId,
        r.claimDay,
        r.codeId,
        r.code,
        Number(r.durationMinutes || 60),
        Number(r.isPremiumAtClaim || 0),
        r.deviceHash ?? null,
        r.ipHash ?? null,
        r.redeemedAt ?? null,
        r.cooldownUntil ?? null,
        r.createdAt
      );
    }
  }

  if (bundle.cooldowns.length > 0) {
    const stmtCooldowns = db.prepare(
      `INSERT OR IGNORE INTO translate_free_cooldowns (
        id, user_id, device_hash, ip_hash, code_id, action_type, cooldown_until, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of bundle.cooldowns) {
      stmtCooldowns.run(
        r.id,
        r.userId,
        r.deviceHash ?? null,
        r.ipHash ?? null,
        r.codeId,
        r.actionType,
        r.cooldownUntil,
        r.createdAt
      );
    }
  }

  if (bundle.jobs.length > 0) {
    const stmtJobs = db.prepare(
      `INSERT INTO translate_jobs (
        id, owner_device_hash, owner_user_id, file_name, file_size_bytes, is_sample,
        title, author, detected_language, source_language, target_language, mode, engine_tier,
        status, phase, total_chapters, completed_chapters, total_paragraphs, completed_paragraphs,
        asset_counts_json, cover_href, book_context_json, error_message,
        b2_file_id, b2_file_name, b2_bucket_id, b2_cloud_status, b2_uploaded_at,
        b2_expires_at, retention_days, account_tier_at_export, b2_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        owner_user_id = COALESCE(excluded.owner_user_id, translate_jobs.owner_user_id),
        source_language = excluded.source_language,
        target_language = excluded.target_language,
        mode = excluded.mode,
        engine_tier = excluded.engine_tier,
        status = excluded.status,
        phase = excluded.phase,
        total_chapters = excluded.total_chapters,
        completed_chapters = excluded.completed_chapters,
        total_paragraphs = excluded.total_paragraphs,
        completed_paragraphs = excluded.completed_paragraphs,
        asset_counts_json = excluded.asset_counts_json,
        cover_href = COALESCE(excluded.cover_href, translate_jobs.cover_href),
        book_context_json = excluded.book_context_json,
        error_message = excluded.error_message,
        b2_file_id = COALESCE(excluded.b2_file_id, translate_jobs.b2_file_id),
        b2_file_name = COALESCE(excluded.b2_file_name, translate_jobs.b2_file_name),
        b2_bucket_id = COALESCE(excluded.b2_bucket_id, translate_jobs.b2_bucket_id),
        b2_cloud_status = excluded.b2_cloud_status,
        b2_uploaded_at = COALESCE(excluded.b2_uploaded_at, translate_jobs.b2_uploaded_at),
        b2_expires_at = COALESCE(excluded.b2_expires_at, translate_jobs.b2_expires_at),
        retention_days = COALESCE(excluded.retention_days, translate_jobs.retention_days),
        account_tier_at_export = COALESCE(excluded.account_tier_at_export, translate_jobs.account_tier_at_export),
        b2_error = excluded.b2_error,
        updated_at = excluded.updated_at
      WHERE excluded.updated_at >= translate_jobs.updated_at`
    );
    for (const r of bundle.jobs) {
      stmtJobs.run(
        r.id,
        r.ownerDeviceHash,
        r.ownerUserId ?? null,
        r.fileName,
        Number(r.fileSizeBytes || 0),
        Number(r.isSample || 0),
        r.title,
        r.author || 'Unknown Author',
        r.detectedLanguage || 'English',
        r.sourceLanguage || 'auto',
        r.targetLanguage || 'German',
        r.mode ?? null,
        r.engineTier ?? null,
        r.status || 'parsed',
        r.phase || 'ready',
        Number(r.totalChapters || 0),
        Number(r.completedChapters || 0),
        Number(r.totalParagraphs || 0),
        Number(r.completedParagraphs || 0),
        r.assetCountsJson || '{}',
        r.coverHref ?? null,
        r.bookContextJson || '{}',
        r.errorMessage ?? null,
        r.b2FileId ?? null,
        r.b2FileName ?? null,
        r.b2BucketId ?? null,
        r.b2CloudStatus || 'none',
        r.b2UploadedAt ?? null,
        r.b2ExpiresAt ?? null,
        r.retentionDays ?? null,
        r.accountTierAtExport ?? null,
        r.b2Error ?? null,
        r.createdAt,
        r.updatedAt
      );
    }
  }
}

export function persistPlatformSettingKeyToCloudBg(key: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    const r = db
      .prepare('SELECT key, value, updated_at FROM platform_settings WHERE key = ?')
      .get(key) as { key: string; value: string; updated_at: string } | undefined;
    if (!r) return;
    await pgDb
      .insert(platformSettings)
      .values({ key: r.key, value: r.value, updatedAt: r.updated_at })
      .onConflictDoUpdate({
        target: platformSettings.key,
        set: { value: r.value, updatedAt: r.updated_at },
      });
  });
}

export async function persistTranslateCodeToCloud(codeId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM translate_access_codes WHERE id = ?').get(codeId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;
  await pgDb
    .insert(translateAccessCodes)
    .values({
      id: String(r.id),
      code: String(r.code),
      tier: String(r.tier),
      durationMinutes: Number(r.duration_minutes || 10),
      label: String(r.label || ''),
      status: String(r.status || 'live'),
      redeemedByDeviceHash: r.redeemed_by_device_hash ? String(r.redeemed_by_device_hash) : null,
      redeemedAt: r.redeemed_at ? String(r.redeemed_at) : null,
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      assignedUserId: r.assigned_user_id ? String(r.assigned_user_id) : null,
      redeemedByUserId: r.redeemed_by_user_id ? String(r.redeemed_by_user_id) : null,
      redeemedIpHash: r.redeemed_ip_hash ? String(r.redeemed_ip_hash) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })
    .onConflictDoUpdate({
      target: translateAccessCodes.id,
      set: {
        tier: String(r.tier),
        durationMinutes: Number(r.duration_minutes || 10),
        label: String(r.label || ''),
        status: String(r.status || 'live'),
        redeemedByDeviceHash: r.redeemed_by_device_hash ? String(r.redeemed_by_device_hash) : null,
        redeemedAt: r.redeemed_at ? String(r.redeemed_at) : null,
        expiresAt: r.expires_at ? String(r.expires_at) : null,
        assignedUserId: r.assigned_user_id ? String(r.assigned_user_id) : null,
        redeemedByUserId: r.redeemed_by_user_id ? String(r.redeemed_by_user_id) : null,
        redeemedIpHash: r.redeemed_ip_hash ? String(r.redeemed_ip_hash) : null,
        updatedAt: String(r.updated_at),
      },
    });
}

export function persistTranslateCodeToCloudBg(codeId: string): void {
  runCloudSyncBg(() => persistTranslateCodeToCloud(codeId));
}

export function removeTranslateCodeFromCloudBg(codeId: string): void {
  runCloudSyncBg(async () => {
    if (!pgDb) return;
    await pgDb.delete(translateAccessCodes).where(eq(translateAccessCodes.id, codeId));
  });
}

export async function persistTranslateDailyClaimToCloud(claimId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM translate_poop_daily_claims WHERE id = ?').get(claimId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;

  const upsert = () =>
    pgDb!
      .insert(translatePoopDailyClaims)
      .values({
        id: String(r.id),
        userId: String(r.user_id),
        claimDay: String(r.claim_day),
        codeId: String(r.code_id),
        code: String(r.code),
        durationMinutes: Number(r.duration_minutes || 60),
        isPremiumAtClaim: Number(r.is_premium_at_claim || 0),
        deviceHash: r.device_hash ? String(r.device_hash) : null,
        ipHash: r.ip_hash ? String(r.ip_hash) : null,
        redeemedAt: r.redeemed_at ? String(r.redeemed_at) : null,
        cooldownUntil: r.cooldown_until ? String(r.cooldown_until) : null,
        createdAt: String(r.created_at),
      })
      .onConflictDoUpdate({
        target: [translatePoopDailyClaims.userId, translatePoopDailyClaims.claimDay],
        set: {
          codeId: String(r.code_id),
          code: String(r.code),
          durationMinutes: Number(r.duration_minutes || 60),
          isPremiumAtClaim: Number(r.is_premium_at_claim || 0),
          deviceHash: r.device_hash ? String(r.device_hash) : null,
          ipHash: r.ip_hash ? String(r.ip_hash) : null,
          redeemedAt: r.redeemed_at ? String(r.redeemed_at) : null,
          cooldownUntil: r.cooldown_until ? String(r.cooldown_until) : null,
        },
      });

  try {
    await upsert();
  } catch (err) {
    if (isPgForeignKeyError(err)) {
      await persistProfileToCloud(String(r.user_id));
      await upsert();
    } else {
      throw err;
    }
  }
}

export function persistTranslateDailyClaimToCloudBg(claimId: string): void {
  runCloudSyncBg(() => persistTranslateDailyClaimToCloud(claimId));
}

export async function persistTranslateCooldownToCloud(cooldownId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM translate_free_cooldowns WHERE id = ?').get(cooldownId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;

  const insertFn = () =>
    pgDb!
      .insert(translateFreeCooldowns)
      .values({
        id: String(r.id),
        userId: String(r.user_id),
        deviceHash: r.device_hash ? String(r.device_hash) : null,
        ipHash: r.ip_hash ? String(r.ip_hash) : null,
        codeId: String(r.code_id),
        actionType: String(r.action_type),
        cooldownUntil: String(r.cooldown_until),
        createdAt: String(r.created_at),
      })
      .onConflictDoNothing();

  try {
    await insertFn();
  } catch (err) {
    if (isPgForeignKeyError(err)) {
      await persistProfileToCloud(String(r.user_id));
      await insertFn();
    } else {
      throw err;
    }
  }
}

export function persistTranslateCooldownToCloudBg(cooldownId: string): void {
  runCloudSyncBg(() => persistTranslateCooldownToCloud(cooldownId));
}

export async function persistTranslateJobToCloud(jobId: string): Promise<void> {
  if (!pgDb) return;
  const r = db.prepare('SELECT * FROM translate_jobs WHERE id = ?').get(jobId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return;

  await pgDb
    .insert(translateJobs)
    .values({
      id: String(r.id),
      ownerDeviceHash: String(r.owner_device_hash),
      ownerUserId: r.owner_user_id ? String(r.owner_user_id) : null,
      fileName: String(r.file_name),
      fileSizeBytes: Number(r.file_size_bytes || 0),
      isSample: Number(r.is_sample || 0),
      title: String(r.title),
      author: String(r.author || 'Unknown Author'),
      detectedLanguage: String(r.detected_language || 'English'),
      sourceLanguage: String(r.source_language || 'auto'),
      targetLanguage: String(r.target_language || 'German'),
      mode: r.mode ? String(r.mode) : null,
      engineTier: r.engine_tier ? String(r.engine_tier) : null,
      status: String(r.status || 'parsed'),
      phase: String(r.phase || 'ready'),
      totalChapters: Number(r.total_chapters || 0),
      completedChapters: Number(r.completed_chapters || 0),
      totalParagraphs: Number(r.total_paragraphs || 0),
      completedParagraphs: Number(r.completed_paragraphs || 0),
      assetCountsJson: String(r.asset_counts_json || '{}'),
      coverHref: r.cover_href ? String(r.cover_href) : null,
      bookContextJson: String(r.book_context_json || '{}'),
      errorMessage: r.error_message ? String(r.error_message) : null,
      b2FileId: r.b2_file_id ? String(r.b2_file_id) : null,
      b2FileName: r.b2_file_name ? String(r.b2_file_name) : null,
      b2BucketId: r.b2_bucket_id ? String(r.b2_bucket_id) : null,
      b2CloudStatus: String(r.b2_cloud_status || 'none'),
      b2UploadedAt: r.b2_uploaded_at ? String(r.b2_uploaded_at) : null,
      b2ExpiresAt: r.b2_expires_at ? String(r.b2_expires_at) : null,
      retentionDays:
        r.retention_days !== null && r.retention_days !== undefined ? Number(r.retention_days) : null,
      accountTierAtExport: r.account_tier_at_export ? String(r.account_tier_at_export) : null,
      b2Error: r.b2_error ? String(r.b2_error) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })
    .onConflictDoUpdate({
      target: translateJobs.id,
      set: {
        ownerUserId: r.owner_user_id ? String(r.owner_user_id) : null,
        sourceLanguage: String(r.source_language || 'auto'),
        targetLanguage: String(r.target_language || 'German'),
        mode: r.mode ? String(r.mode) : null,
        engineTier: r.engine_tier ? String(r.engine_tier) : null,
        status: String(r.status || 'parsed'),
        phase: String(r.phase || 'ready'),
        totalChapters: Number(r.total_chapters || 0),
        completedChapters: Number(r.completed_chapters || 0),
        totalParagraphs: Number(r.total_paragraphs || 0),
        completedParagraphs: Number(r.completed_paragraphs || 0),
        coverHref: r.cover_href ? String(r.cover_href) : null,
        bookContextJson: String(r.book_context_json || '{}'),
        errorMessage: r.error_message ? String(r.error_message) : null,
        b2FileId: r.b2_file_id ? String(r.b2_file_id) : null,
        b2FileName: r.b2_file_name ? String(r.b2_file_name) : null,
        b2BucketId: r.b2_bucket_id ? String(r.b2_bucket_id) : null,
        b2CloudStatus: String(r.b2_cloud_status || 'none'),
        b2UploadedAt: r.b2_uploaded_at ? String(r.b2_uploaded_at) : null,
        b2ExpiresAt: r.b2_expires_at ? String(r.b2_expires_at) : null,
        retentionDays:
          r.retention_days !== null && r.retention_days !== undefined ? Number(r.retention_days) : null,
        accountTierAtExport: r.account_tier_at_export ? String(r.account_tier_at_export) : null,
        b2Error: r.b2_error ? String(r.b2_error) : null,
        updatedAt: String(r.updated_at),
      },
    });
}

export function persistTranslateJobToCloudBg(jobId: string): void {
  runCloudSyncBg(() => persistTranslateJobToCloud(jobId));
}

export async function removeTranslateJobFromCloud(jobId: string): Promise<void> {
  if (!pgDb) return;
  try {
    await pgDb.delete(translateJobs).where(eq(translateJobs.id, jobId));
  } catch (err) {
    console.warn('[cloudsql-sync] remove translate job warning:', err instanceof Error ? err.message : err);
  }
}

export interface TranslateJobFilesPayload {
  originalEpub?: Buffer;
  checkpointJson?: string;
  outputEpub?: Buffer;
  coverBin?: Buffer;
  coverMime?: string;
}

export async function persistTranslateJobFilesToCloud(
  jobId: string,
  parts: TranslateJobFilesPayload
): Promise<void> {
  if (!pgDb) return;
  const now = new Date().toISOString();
  const updateSet: Record<string, string | null> = { updatedAt: now };

  if (parts.originalEpub !== undefined) {
    updateSet.originalEpubB64 = parts.originalEpub.toString('base64');
  }
  if (parts.checkpointJson !== undefined) {
    updateSet.checkpointJson = parts.checkpointJson;
  }
  if (parts.outputEpub !== undefined) {
    updateSet.outputEpubB64 = parts.outputEpub.toString('base64');
  }
  if (parts.coverBin !== undefined) {
    updateSet.coverBinB64 = parts.coverBin.toString('base64');
  }
  if (parts.coverMime !== undefined) {
    updateSet.coverMime = parts.coverMime;
  }

  const upsert = () =>
    pgDb!
      .insert(translateJobFiles)
      .values({
        jobId,
        originalEpubB64: updateSet.originalEpubB64 ?? null,
        checkpointJson: updateSet.checkpointJson ?? null,
        outputEpubB64: updateSet.outputEpubB64 ?? null,
        coverBinB64: updateSet.coverBinB64 ?? null,
        coverMime: updateSet.coverMime ?? null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: translateJobFiles.jobId,
        set: updateSet,
      });

  try {
    await upsert();
  } catch (err) {
    if (isPgForeignKeyError(err)) {
      await persistTranslateJobToCloud(jobId);
      await upsert();
    } else {
      throw err;
    }
  }
}

export function persistTranslateJobFilesToCloudBg(
  jobId: string,
  parts: TranslateJobFilesPayload
): void {
  runCloudSyncBg(() => persistTranslateJobFilesToCloud(jobId, parts));
}

function writeFileAtomic(targetPath: string, data: Buffer | string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  if (typeof data === 'string') {
    fs.writeFileSync(tmpPath, data, 'utf8');
  } else {
    fs.writeFileSync(tmpPath, data);
  }
  fs.renameSync(tmpPath, targetPath);
}

const jobFileHydrationInFlight = new Map<string, Promise<boolean>>();

export async function hydrateTranslateJobFilesFromCloud(
  jobId: string,
  opts: {
    includeOriginal?: boolean;
    includeCheckpoint?: boolean;
    includeOutput?: boolean;
    includeCover?: boolean;
  } = {}
): Promise<boolean> {
  if (!pgDb) return false;
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(jobId)) return false;

  const needOriginal = opts.includeOriginal ?? false;
  const needCheckpoint = opts.includeCheckpoint ?? true;
  const needOutput = opts.includeOutput ?? false;
  const needCover = opts.includeCover ?? false;

  const jobDir = path.resolve(DATA_DIR, 'translate', 'jobs', path.basename(jobId));
  const ownerPath = path.resolve(jobDir, 'owner.txt');
  const origPath = path.resolve(jobDir, 'original.epub');
  const cpPath = path.resolve(jobDir, 'checkpoint.json');
  const outPath = path.resolve(jobDir, 'output.epub');
  const coverPath = path.resolve(jobDir, 'cover.bin');
  const coverMimePath = path.resolve(jobDir, 'cover.mime');

  const alreadySatisfied =
    fs.existsSync(ownerPath) &&
    (!needOriginal || fs.existsSync(origPath)) &&
    (!needCheckpoint || fs.existsSync(cpPath)) &&
    (!needOutput || fs.existsSync(outPath)) &&
    (!needCover || fs.existsSync(coverPath));

  if (alreadySatisfied) return true;

  const cacheKey = `${jobId}:${needOriginal ? 1 : 0}${needCheckpoint ? 1 : 0}${needOutput ? 1 : 0}${needCover ? 1 : 0}`;
  const existing = jobFileHydrationInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    try {
      const localJobRow = db
        .prepare('SELECT owner_device_hash FROM translate_jobs WHERE id = ?')
        .get(jobId) as { owner_device_hash?: string } | undefined;

      const selectedCols: {
        jobId: typeof translateJobFiles.jobId;
        originalEpubB64?: typeof translateJobFiles.originalEpubB64;
        checkpointJson?: typeof translateJobFiles.checkpointJson;
        outputEpubB64?: typeof translateJobFiles.outputEpubB64;
        coverBinB64?: typeof translateJobFiles.coverBinB64;
        coverMime?: typeof translateJobFiles.coverMime;
      } = { jobId: translateJobFiles.jobId };

      if (needOriginal) selectedCols.originalEpubB64 = translateJobFiles.originalEpubB64;
      if (needCheckpoint) selectedCols.checkpointJson = translateJobFiles.checkpointJson;
      if (needOutput) selectedCols.outputEpubB64 = translateJobFiles.outputEpubB64;
      if (needCover) {
        selectedCols.coverBinB64 = translateJobFiles.coverBinB64;
        selectedCols.coverMime = translateJobFiles.coverMime;
      }

      const rows = await pgDb!
        .select(selectedCols)
        .from(translateJobFiles)
        .where(eq(translateJobFiles.jobId, jobId))
        .limit(1);

      const fileRow = rows[0];

      if (localJobRow?.owner_device_hash && !fs.existsSync(ownerPath)) {
        writeFileAtomic(ownerPath, localJobRow.owner_device_hash);
      } else if (!fs.existsSync(ownerPath)) {
        const pgJob = await pgDb!
          .select({ ownerDeviceHash: translateJobs.ownerDeviceHash })
          .from(translateJobs)
          .where(eq(translateJobs.id, jobId))
          .limit(1);
        if (pgJob[0]?.ownerDeviceHash) {
          writeFileAtomic(ownerPath, pgJob[0].ownerDeviceHash);
        }
      }

      if (!fileRow) return false;

      let wroteAny = false;
      if (needOriginal && fileRow.originalEpubB64 && !fs.existsSync(origPath)) {
        writeFileAtomic(origPath, Buffer.from(fileRow.originalEpubB64, 'base64'));
        wroteAny = true;
      }
      if (needCheckpoint && fileRow.checkpointJson && !fs.existsSync(cpPath)) {
        writeFileAtomic(cpPath, fileRow.checkpointJson);
        wroteAny = true;
      }
      if (needOutput && fileRow.outputEpubB64 && !fs.existsSync(outPath)) {
        writeFileAtomic(outPath, Buffer.from(fileRow.outputEpubB64, 'base64'));
        wroteAny = true;
      }
      if (needCover && fileRow.coverBinB64 && !fs.existsSync(coverPath)) {
        writeFileAtomic(coverPath, Buffer.from(fileRow.coverBinB64, 'base64'));
        if (fileRow.coverMime) {
          writeFileAtomic(coverMimePath, fileRow.coverMime);
        }
        wroteAny = true;
      }

      return wroteAny || fs.existsSync(cpPath) || fs.existsSync(outPath) || fs.existsSync(origPath);
    } catch (err) {
      console.warn(`[cloudsql-sync] hydrate job files (${jobId}) warning:`, err instanceof Error ? err.message : err);
      return false;
    }
  })().finally(() => {
    jobFileHydrationInFlight.delete(cacheKey);
  });

  jobFileHydrationInFlight.set(cacheKey, task);
  return task;
}

let lastTranslateSyncAt = 0;

export async function syncTranslateDataFromCloud(force = false): Promise<void> {
  if (!pgDb) return;
  const now = Date.now();
  if (!force && now - lastTranslateSyncAt < 8000) return;
  lastTranslateSyncAt = now;
  try {
    const [codes, claims, cooldowns, jobs] = await Promise.all([
      pgDb.select().from(translateAccessCodes),
      pgDb.select().from(translatePoopDailyClaims),
      pgDb.select().from(translateFreeCooldowns),
      pgDb.select().from(translateJobs),
    ]);
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
    try {
      upsertTranslateRowsIntoSqlite({ codes, claims, cooldowns, jobs });
      db.exec('COMMIT; PRAGMA foreign_keys = ON;');
    } catch (err) {
      db.exec('ROLLBACK; PRAGMA foreign_keys = ON;');
      throw err;
    }
  } catch (err) {
    console.warn('[cloudsql-sync] sync translate data warning:', err instanceof Error ? err.message : err);
  }
}

export async function persistMikoVoiceUsageToCloud(userId: string, day: string): Promise<void> {
  if (!pgDb) return;
  const r = db
    .prepare('SELECT user_id, day, seconds FROM miko_voice_usage WHERE user_id = ? AND day = ?')
    .get(userId, day) as { user_id: string; day: string; seconds: number } | undefined;
  if (!r) return;
  await pgDb
    .insert(mikoVoiceUsage)
    .values({
      userId: r.user_id,
      day: r.day,
      seconds: Number(r.seconds || 0),
    })
    .onConflictDoUpdate({
      target: [mikoVoiceUsage.userId, mikoVoiceUsage.day],
      set: {
        seconds: Number(r.seconds || 0),
      },
    });
}

export function persistMikoVoiceUsageToCloudBg(userId: string, day: string): void {
  runCloudSyncBg(() => persistMikoVoiceUsageToCloud(userId, day));
}

