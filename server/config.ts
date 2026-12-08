import crypto from 'node:crypto';
import fs from 'node:fs';
import { isB2Configured } from './b2.ts';
import { UPLOADS_DIR, db } from './db.ts';
import { persistStorageErrorToCloud } from './cloudSync.ts';
import { isCloudSqlConfigured } from '../src/db/index.ts';

export type StorageProviderKind = 'cloudsql-postgres' | 'local-disk' | 'supabase-hybrid';

export interface PlatformSettingsState {
  // Feature switches
  registrationEnabled: boolean;
  messagingEnabled: boolean;
  attachmentsEnabled: boolean;
  imageUploadsEnabled: boolean;
  documentUploadsEnabled: boolean;
  premiumStorageEnabled: boolean;
  premiumPrivilegesEnabled: boolean;
  readReceiptsEnabled: boolean;
  typingIndicatorsEnabled: boolean;
  onlineStatusEnabled: boolean;
  lastSeenEnabled: boolean;
  profilePhotoUploadsEnabled: boolean;
  userSearchEnabled: boolean;
  inviteLinksEnabled: boolean;
  messageEditingEnabled: boolean;
  messageDeletionEnabled: boolean;
  deleteForEveryoneEnabled: boolean;
  userReportsEnabled: boolean;
  userBlockingEnabled: boolean;
  maintenanceMode: boolean;
  pwaInstallEnabled: boolean;
  p2pBuddyEnabled: boolean;
  mikoVoiceEnabled: boolean;
  mikoVoiceDailyMinutes: number;
  mikoVoiceMaxCallMinutes: number;
  mikoVoiceSilenceSeconds: number;
  mikoVoicePitchEn: number;
  mikoVoicePitchOther: number;
  voiceCallsEnabled: boolean;
  turnRelayEnabled: boolean;
  turnWarn80Enabled: boolean;
  turnWarn90Enabled: boolean;
  turnAutoDisabledByQuota: boolean;
  meteredRealtimeEnabled: boolean;
  realtimeForceWebsocket: boolean;
  meterRtWarn80Enabled: boolean;
  meterRtWarn90Enabled: boolean;
  meterRtAutoDisabledByQuota: boolean;

  // Numeric & text limits
  turnQuotaGb: number;
  turnSafetyBufferGb: number;
  turnLastUsageGb: number | null;
  turnLastCycleResetAt: string | null;
  turnLastCycleKey: string | null;
  turnLastCheckedAt: string | null;
  meterRtQuotaMsgs: number;
  meterRtBufferMsgs: number;
  meterRtLastUsageMsgs: number | null;
  meterRtLastPeriodStart: number | null;
  meterRtLastPeriodEnd: number | null;
  meterRtLastCycleResetAt: string | null;
  meterRtLastCheckedAt: string | null;
  freeStorageQuotaMb: number;
  freeMaxFileSizeMb: number;
  premiumMaxFileSizeMb: number;
  maxAvatarSizeMb: number;
  platformStorageCapMb: number;
  maintenanceBanner: string;
}

export interface InfrastructureCapacity {
  storageProvider: StorageProviderKind;
  supabaseConfigured: boolean;
  infraFreeBytes: number;
  infraTotalBytes: number;
  totalPlatformUsedBytes: number;
  platformCapBytes: number | null;
  availablePlatformBytes: number;
  maxSupportableFileBytes: number;
  providerNotice: string;
}

export interface UserStorageStatus {
  userId: string;
  isPremium: boolean;
  effectivePremium: boolean;
  globalPremiumEnabled: boolean;
  premiumPrivilegesEnabled: boolean;
  usedBytes: number;
  pendingBytes: number;
  fileCount: number;
  freeQuotaMb: number;
  quotaBytes: number | null;
  remainingBytes: number;
  maxFileSizeMb: number;
  maxFileSizeBytes: number;
  quotaReached: boolean;
  infraFreeBytes: number;
  storageProvider: StorageProviderKind;
  providerNotice: string;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  return raw === 'true';
}

function parseNum(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function parseFloatClamped(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  return Math.round(clamped * 100) / 100;
}

export function isSupabaseConfigured(): boolean {
  // Supabase intentionally turned off while Cloud SQL + Firebase handle accounts, chats & files
  return (
    process.env.ENABLE_SUPABASE === 'true' &&
    Boolean(
      process.env.VITE_SUPABASE_URL &&
        process.env.VITE_SUPABASE_ANON_KEY &&
        process.env.VITE_SUPABASE_URL.trim().length > 0 &&
        process.env.VITE_SUPABASE_ANON_KEY.trim().length > 0
    )
  );
}

export function getPlatformConfig(): PlatformSettingsState {
  const rows = db
    .prepare("SELECT key, value FROM platform_settings WHERE key NOT LIKE 'p2p_exclusive_%'")
    .all() as {
    key: string;
    value: string;
  }[];
  const map = new Map<string, string>();
  for (const r of rows) map.set(r.key, r.value);

  return {
    registrationEnabled: parseBool(map.get('registration_enabled'), true),
    messagingEnabled: parseBool(map.get('messaging_enabled'), true),
    attachmentsEnabled: parseBool(map.get('attachments_enabled'), true),
    imageUploadsEnabled: parseBool(map.get('image_uploads_enabled'), true),
    documentUploadsEnabled: parseBool(map.get('document_uploads_enabled'), true),
    premiumStorageEnabled: parseBool(map.get('premium_storage_enabled'), true),
    premiumPrivilegesEnabled: parseBool(map.get('premium_privileges_enabled'), true),
    readReceiptsEnabled: parseBool(map.get('read_receipts_enabled'), true),
    typingIndicatorsEnabled: parseBool(map.get('typing_indicators_enabled'), true),
    onlineStatusEnabled: parseBool(map.get('online_status_enabled'), true),
    lastSeenEnabled: parseBool(map.get('last_seen_enabled'), true),
    profilePhotoUploadsEnabled: parseBool(map.get('profile_photo_uploads_enabled'), true),
    userSearchEnabled: parseBool(map.get('user_search_enabled'), true),
    inviteLinksEnabled: parseBool(map.get('invite_links_enabled'), true),
    messageEditingEnabled: parseBool(map.get('message_editing_enabled'), true),
    messageDeletionEnabled: parseBool(map.get('message_deletion_enabled'), true),
    deleteForEveryoneEnabled: parseBool(map.get('delete_for_everyone_enabled'), true),
    userReportsEnabled: parseBool(map.get('user_reports_enabled'), true),
    userBlockingEnabled: parseBool(map.get('user_blocking_enabled'), true),
    maintenanceMode: parseBool(map.get('maintenance_mode'), false),
    pwaInstallEnabled: parseBool(map.get('pwa_install_enabled'), true),
    p2pBuddyEnabled: parseBool(map.get('p2p_buddy_enabled'), true),
    mikoVoiceEnabled: parseBool(map.get('miko_voice_enabled'), true),
    mikoVoiceDailyMinutes: parseNum(map.get('miko_voice_daily_minutes'), 10, 0, 600),
    mikoVoiceMaxCallMinutes: parseNum(map.get('miko_voice_max_call_minutes'), 10, 1, 60),
    mikoVoiceSilenceSeconds: parseNum(map.get('miko_voice_silence_seconds'), 30, 10, 120),
    mikoVoicePitchEn: parseFloatClamped(map.get('miko_voice_pitch_en'), 1.12, 1.0, 1.25),
    mikoVoicePitchOther: parseFloatClamped(map.get('miko_voice_pitch_other'), 1.06, 1.0, 1.25),
    voiceCallsEnabled: parseBool(map.get('voice_calls_enabled'), true),
    turnRelayEnabled: parseBool(map.get('turn_relay_enabled'), true),
    turnWarn80Enabled: parseBool(map.get('turn_warn_80_enabled'), true),
    turnWarn90Enabled: parseBool(map.get('turn_warn_90_enabled'), true),
    turnAutoDisabledByQuota: parseBool(map.get('turn_auto_disabled_by_quota'), false),
    meteredRealtimeEnabled: parseBool(map.get('metered_realtime_enabled'), true),
    realtimeForceWebsocket: parseBool(map.get('meter_rt_force_websocket'), false),
    meterRtWarn80Enabled: parseBool(map.get('meter_rt_warn_80_enabled'), true),
    meterRtWarn90Enabled: parseBool(map.get('meter_rt_warn_90_enabled'), true),
    meterRtAutoDisabledByQuota: parseBool(map.get('meter_rt_auto_disabled_by_quota'), false),

    turnQuotaGb: parseNum(map.get('turn_quota_gb'), 20, 1, 10000),
    turnSafetyBufferGb: parseNum(map.get('turn_safety_buffer_gb'), 1, 0, 500),
    turnLastUsageGb: (() => {
      const raw = map.get('turn_last_usage_gb');
      if (!raw || raw.trim() === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? n : null;
    })(),
    turnLastCycleResetAt: map.get('turn_last_cycle_reset_at') || null,
    turnLastCycleKey: map.get('turn_last_cycle_key') || null,
    turnLastCheckedAt: map.get('turn_last_checked_at') || null,
    meterRtQuotaMsgs: parseNum(map.get('meter_rt_quota_msgs'), 100000, 1000, 100000000),
    meterRtBufferMsgs: parseNum(map.get('meter_rt_buffer_msgs'), 5000, 0, 50000000),
    meterRtLastUsageMsgs: (() => {
      const raw = map.get('meter_rt_last_usage_msgs');
      if (!raw || raw.trim() === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
    })(),
    meterRtLastPeriodStart: (() => {
      const raw = map.get('meter_rt_last_period_start');
      if (!raw || raw.trim() === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
    })(),
    meterRtLastPeriodEnd: (() => {
      const raw = map.get('meter_rt_last_period_end');
      if (!raw || raw.trim() === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
    })(),
    meterRtLastCycleResetAt: map.get('meter_rt_last_cycle_reset_at') || null,
    meterRtLastCheckedAt: map.get('meter_rt_last_checked_at') || null,

    freeStorageQuotaMb: parseNum(
      map.get('free_storage_quota_mb') ?? map.get('total_storage_quota_mb'),
      900,
      50,
      10240
    ),
    freeMaxFileSizeMb: parseNum(map.get('free_max_file_size_mb'), 10, 1, 100),
    premiumMaxFileSizeMb: parseNum(map.get('premium_max_file_size_mb'), 5120, 10, 10240),
    maxAvatarSizeMb: parseNum(map.get('max_avatar_size_mb'), 2, 1, 10),
    platformStorageCapMb: parseNum(map.get('platform_storage_cap_mb'), 0, 0, 1048576),
    maintenanceBanner: map.get('maintenance_banner') ?? '',
  };
}

export function getTotalUploadsBytes(): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(file_size_bytes), 0) AS total FROM attachments')
    .get() as { total: number };
  return Number(row.total || 0);
}

export function getUserPendingUploadBytes(userId: string): number {
  const row = db
    .prepare(
      "SELECT COALESCE(SUM(uploaded_bytes), 0) AS total FROM resumable_uploads WHERE uploader_id = ? AND status = 'uploading'"
    )
    .get(userId) as { total: number };
  return Number(row.total || 0);
}

export function getUserUploadsStats(userId: string): { usedBytes: number; fileCount: number } {
  const row = db
    .prepare(
      'SELECT COALESCE(SUM(file_size_bytes), 0) AS used_bytes, COUNT(*) AS file_count FROM attachments WHERE uploader_id = ?'
    )
    .get(userId) as { used_bytes: number; file_count: number };
  return {
    usedBytes: Number(row.used_bytes || 0),
    fileCount: Number(row.file_count || 0),
  };
}

export function getInfrastructureCapacity(config?: PlatformSettingsState): InfrastructureCapacity {
  const cfg = config || getPlatformConfig();
  const totalPlatformUsedBytes = getTotalUploadsBytes();
  const supabaseConfigured = isSupabaseConfigured();
  const cloudSqlConfigured = isCloudSqlConfigured();

  let infraFreeBytes = 0;
  let infraTotalBytes = 0;
  try {
    const stats = fs.statfsSync(UPLOADS_DIR);
    const bsize = Number(stats.bsize || 4096);
    infraFreeBytes = Number(stats.bavail || 0) * bsize;
    infraTotalBytes = Number(stats.blocks || 0) * bsize;
  } catch {
    infraFreeBytes = 0;
    infraTotalBytes = 0;
  }

  const platformCapBytes =
    cfg.platformStorageCapMb > 0 ? cfg.platformStorageCapMb * 1024 * 1024 : null;
  const remainingPlatformCap =
    platformCapBytes !== null
      ? Math.max(0, platformCapBytes - totalPlatformUsedBytes)
      : infraFreeBytes;

  const availablePlatformBytes = Math.min(infraFreeBytes, remainingPlatformCap);

  // Leave a 128 MB safety reserve so host disk/DB never hits 100% full
  const safetyReserve = 128 * 1024 * 1024;
  const maxSupportableFileBytes = Math.max(0, availablePlatformBytes - safetyReserve);

  const freeGb = (infraFreeBytes / (1024 * 1024 * 1024)).toFixed(1);
  const storageProvider: StorageProviderKind = cloudSqlConfigured
    ? 'cloudsql-postgres'
    : supabaseConfigured
      ? 'supabase-hybrid'
      : 'local-disk';

  const b2Ready = isB2Configured();
  const providerNotice = cloudSqlConfigured
    ? b2Ready
      ? `Backblaze B2 cloud media storage + Cloud SQL link persistence active (${freeGb} GB temp host buffer free).`
      : `Cloud SQL link persistence active (${freeGb} GB host disk active; set B2_APPLICATION_KEY_ID & B2_APPLICATION_KEY in Secrets to enable Backblaze B2 offload).`
    : b2Ready
      ? `Backblaze B2 cloud media storage active (${freeGb} GB temp host buffer free).`
      : `Encrypted chunked local disk storage active (${freeGb} GB free on server volume).`;

  return {
    storageProvider,
    supabaseConfigured,
    infraFreeBytes,
    infraTotalBytes,
    totalPlatformUsedBytes,
    platformCapBytes,
    availablePlatformBytes,
    maxSupportableFileBytes,
    providerNotice,
  };
}

export function getUserStorageStatus(userId: string): UserStorageStatus {
  const cfg = getPlatformConfig();
  const infra = getInfrastructureCapacity(cfg);
  const profile = db
    .prepare('SELECT is_premium FROM profiles WHERE id = ?')
    .get(userId) as { is_premium?: number } | undefined;

  const isPremium = Boolean(profile?.is_premium);
  const effectivePremium = isPremium && cfg.premiumStorageEnabled && cfg.premiumPrivilegesEnabled;
  const { usedBytes, fileCount } = getUserUploadsStats(userId);
  const pendingBytes = getUserPendingUploadBytes(userId);

  const freeQuotaBytes = cfg.freeStorageQuotaMb * 1024 * 1024;
  const freeMaxFileBytes = cfg.freeMaxFileSizeMb * 1024 * 1024;
  const configuredPremiumMaxBytes = cfg.premiumMaxFileSizeMb * 1024 * 1024;

  if (effectivePremium) {
    const maxFileSizeBytes = Math.min(
      configuredPremiumMaxBytes,
      infra.maxSupportableFileBytes
    );
    const maxFileSizeMb = Math.floor(maxFileSizeBytes / (1024 * 1024));
    return {
      userId,
      isPremium,
      effectivePremium: true,
      globalPremiumEnabled: cfg.premiumStorageEnabled,
      premiumPrivilegesEnabled: cfg.premiumPrivilegesEnabled,
      usedBytes,
      pendingBytes,
      fileCount,
      freeQuotaMb: cfg.freeStorageQuotaMb,
      quotaBytes: null,
      remainingBytes: infra.maxSupportableFileBytes,
      maxFileSizeMb,
      maxFileSizeBytes,
      quotaReached: infra.maxSupportableFileBytes <= 0,
      infraFreeBytes: infra.infraFreeBytes,
      storageProvider: infra.storageProvider,
      providerNotice: infra.providerNotice,
    };
  }

  const remainingFree = Math.max(0, freeQuotaBytes - usedBytes);
  const maxFileSizeBytes = Math.min(freeMaxFileBytes, infra.maxSupportableFileBytes);
  return {
    userId,
    isPremium,
    effectivePremium: false,
    globalPremiumEnabled: cfg.premiumStorageEnabled,
    premiumPrivilegesEnabled: cfg.premiumPrivilegesEnabled,
    usedBytes,
    pendingBytes,
    fileCount,
    freeQuotaMb: cfg.freeStorageQuotaMb,
    quotaBytes: freeQuotaBytes,
    remainingBytes: Math.min(remainingFree, infra.maxSupportableFileBytes),
    maxFileSizeMb: Math.floor(maxFileSizeBytes / (1024 * 1024)),
    maxFileSizeBytes,
    quotaReached: usedBytes >= freeQuotaBytes || infra.maxSupportableFileBytes <= 0,
    infraFreeBytes: infra.infraFreeBytes,
    storageProvider: infra.storageProvider,
    providerNotice: infra.providerNotice,
  };
}

export function logStorageError(params: {
  userId?: string | null;
  conversationId?: string | null;
  errorCode: string;
  errorMessage: string;
  fileName?: string | null;
  attemptedBytes?: number | null;
}): void {
  try {
    let username: string | null = null;
    if (params.userId) {
      const row = db
        .prepare('SELECT username FROM profiles WHERE id = ?')
        .get(params.userId) as { username: string } | undefined;
      username = row?.username || null;
    }
    const errorId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO storage_errors (
        id, user_id, username, conversation_id, error_code, error_message, file_name, attempted_bytes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      errorId,
      params.userId ?? null,
      username,
      params.conversationId ?? null,
      params.errorCode.slice(0, 80),
      params.errorMessage.slice(0, 500),
      params.fileName ? params.fileName.slice(0, 180) : null,
      typeof params.attemptedBytes === 'number' && Number.isFinite(params.attemptedBytes)
        ? Math.floor(params.attemptedBytes)
        : null,
      new Date().toISOString()
    );
    persistStorageErrorToCloud(errorId);
  } catch {
    // Non-fatal logging failure
  }
}
