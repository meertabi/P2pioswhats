import crypto from 'node:crypto';
import { cert, deleteApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging';
import { db } from './db.ts';
import type { PushNotificationPayload } from './push.ts';
import { removePushSubscriptionsForDeviceFromCloud } from './cloudSync.ts';

const FCM_APP_NAME = 'android-push';
const DEFAULT_FCM_PROJECT_ID = 'p2p-chats-android-push';
const DEFAULT_ANDROID_PACKAGE = 'com.p2pchats.app';
const STALE_TOKEN_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

interface ParsedFcmCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  fingerprint: string;
}

let cachedCreds: ParsedFcmCredentials | null = null;
let cachedApp: App | null = null;
let lastPrunedAtMs = 0;

function normalizePrivateKey(raw: string): string {
  return raw.replace(/\\n/g, '\n').trim();
}

function parseServiceAccountJson(raw: string): ServiceAccount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const candidates: string[] = [trimmed];
  if (!trimmed.startsWith('{')) {
    try {
      const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
      if (decoded.startsWith('{')) candidates.push(decoded);
    } catch {
      // Ignore invalid base64
    }
  }

  for (const jsonText of candidates) {
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      const projectId =
        typeof parsed.project_id === 'string'
          ? parsed.project_id.trim()
          : typeof parsed.projectId === 'string'
            ? parsed.projectId.trim()
            : '';
      const clientEmail =
        typeof parsed.client_email === 'string'
          ? parsed.client_email.trim()
          : typeof parsed.clientEmail === 'string'
            ? parsed.clientEmail.trim()
            : '';
      const privateKeyRaw =
        typeof parsed.private_key === 'string'
          ? parsed.private_key
          : typeof parsed.privateKey === 'string'
            ? parsed.privateKey
            : '';
      const privateKey = normalizePrivateKey(privateKeyRaw);

      if (
        projectId &&
        clientEmail &&
        privateKey.includes('BEGIN') &&
        privateKey.includes('PRIVATE KEY')
      ) {
        return {
          projectId,
          clientEmail,
          privateKey,
        };
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function loadFcmCredentials(): ParsedFcmCredentials | null {
  const jsonEnv = (process.env.FIREBASE_FCM_SERVICE_ACCOUNT || '').trim();
  const explicitProjectId = (process.env.FIREBASE_FCM_PROJECT_ID || '').trim();
  const explicitClientEmail = (process.env.FIREBASE_FCM_CLIENT_EMAIL || '').trim();
  const explicitPrivateKey = normalizePrivateKey(process.env.FIREBASE_FCM_PRIVATE_KEY || '');

  let projectId = '';
  let clientEmail = '';
  let privateKey = '';

  if (jsonEnv) {
    const parsed = parseServiceAccountJson(jsonEnv);
    if (!parsed || !parsed.projectId || !parsed.clientEmail || !parsed.privateKey) {
      return null;
    }
    if (explicitProjectId && parsed.projectId !== explicitProjectId) {
      return null;
    }
    projectId = parsed.projectId;
    clientEmail = parsed.clientEmail;
    privateKey = parsed.privateKey;
  } else if (explicitClientEmail && explicitPrivateKey) {
    projectId = explicitProjectId || DEFAULT_FCM_PROJECT_ID;
    clientEmail = explicitClientEmail;
    privateKey = explicitPrivateKey;
  } else {
    return null;
  }

  if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
    return null;
  }

  const fingerprint = crypto
    .createHash('sha256')
    .update(`${projectId}|${clientEmail}|${privateKey}`)
    .digest('hex');

  return {
    projectId,
    clientEmail,
    privateKey,
    fingerprint,
  };
}

async function getFcmMessagingApp(): Promise<{ app: App; creds: ParsedFcmCredentials } | null> {
  const creds = loadFcmCredentials();
  if (!creds) return null;

  if (cachedApp && cachedCreds && cachedCreds.fingerprint === creds.fingerprint) {
    return { app: cachedApp, creds };
  }

  const existing = getApps().find((a) => a.name === FCM_APP_NAME);
  if (existing) {
    if (cachedCreds && cachedCreds.fingerprint === creds.fingerprint) {
      cachedApp = existing;
      return { app: existing, creds };
    }
    await deleteApp(existing).catch(() => {});
    cachedApp = null;
  }

  // Named isolated app ("android-push") so default website Firebase app stays completely separate
  const app = initializeApp(
    {
      credential: cert({
        projectId: creds.projectId,
        clientEmail: creds.clientEmail,
        privateKey: creds.privateKey,
      }),
      projectId: creds.projectId,
    },
    FCM_APP_NAME
  );
  cachedApp = app;
  cachedCreds = creds;
  return { app, creds };
}

export function getFcmConfigStatus(): {
  configured: boolean;
  projectId: string;
  packageName: string;
} {
  const creds = loadFcmCredentials();
  return {
    configured: Boolean(creds),
    projectId: creds?.projectId || (process.env.FIREBASE_FCM_PROJECT_ID || '').trim() || DEFAULT_FCM_PROJECT_ID,
    packageName: DEFAULT_ANDROID_PACKAGE,
  };
}

export function isFcmConfigured(): boolean {
  return Boolean(loadFcmCredentials());
}

export function validateFcmTokenFormat(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (trimmed.length < 32 || trimmed.length > 4096) return null;
  if (!/^[A-Za-z0-9:_.-]+$/.test(trimmed)) return null;
  return trimmed;
}

export function validateAndroidPackageName(pkg: unknown): string | null {
  if (pkg === undefined || pkg === null || pkg === '') return DEFAULT_ANDROID_PACKAGE;
  if (typeof pkg !== 'string') return null;
  const trimmed = pkg.trim();
  if (!/^[a-zA-Z0-9_.]{3,128}$/.test(trimmed)) return null;
  return trimmed;
}

export function pruneStaleFcmTokens(force = false): number {
  const nowMs = Date.now();
  if (!force && nowMs - lastPrunedAtMs < 60 * 60 * 1000) {
    return 0;
  }
  lastPrunedAtMs = nowMs;

  const cutoffIso = new Date(nowMs - STALE_TOKEN_MAX_AGE_MS).toISOString();
  try {
    const expiredResult = db
      .prepare('DELETE FROM fcm_device_tokens WHERE last_seen_at < ?')
      .run(cutoffIso);
    const orphanDeviceResult = db
      .prepare(
        `DELETE FROM fcm_device_tokens
         WHERE device_id IS NOT NULL
           AND device_id NOT IN (SELECT id FROM user_devices)`
      )
      .run();
    return Number(expiredResult.changes || 0) + Number(orphanDeviceResult.changes || 0);
  } catch {
    return 0;
  }
}

export function upsertFcmDeviceToken(params: {
  userId: string;
  fcmToken: string;
  deviceId?: string | null;
  packageName?: string;
  appVersion?: string | null;
  deviceLabel?: string | null;
}): { id: string; deduplicatedWebPush: number } {
  const now = new Date().toISOString();
  const packageName = params.packageName || DEFAULT_ANDROID_PACKAGE;
  const appVersion = params.appVersion ? params.appVersion.slice(0, 64) : null;
  const deviceLabel = params.deviceLabel ? params.deviceLabel.slice(0, 120) : null;
  const deviceId = params.deviceId || null;

  const existing = db
    .prepare('SELECT id FROM fcm_device_tokens WHERE fcm_token = ?')
    .get(params.fcmToken) as { id: string } | undefined;

  const id = existing?.id || crypto.randomUUID();

  // ON CONFLICT(fcm_token) reassigns ownership cleanly when a user switches accounts on the same APK
  db.prepare(
    `INSERT INTO fcm_device_tokens (
      id, user_id, fcm_token, device_id, package_name, platform, app_version, device_label, last_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'android', ?, ?, ?, ?, ?)
    ON CONFLICT(fcm_token) DO UPDATE SET
      user_id = excluded.user_id,
      device_id = excluded.device_id,
      package_name = excluded.package_name,
      app_version = excluded.app_version,
      device_label = excluded.device_label,
      last_seen_at = excluded.last_seen_at,
      updated_at = excluded.updated_at`
  ).run(
    id,
    params.userId,
    params.fcmToken,
    deviceId,
    packageName,
    appVersion,
    deviceLabel,
    now,
    now,
    now
  );

  // Deduplicate: if this authenticated device also registered a Web Push subscription inside the APK WebView, remove it
  let deduplicatedWebPush = 0;
  if (deviceId) {
    const res = db
      .prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND device_id = ?')
      .run(params.userId, deviceId);
    deduplicatedWebPush = Number(res.changes || 0);
    if (deduplicatedWebPush > 0) {
      removePushSubscriptionsForDeviceFromCloud(params.userId, deviceId);
    }
  }

  pruneStaleFcmTokens(false);
  return { id, deduplicatedWebPush };
}

export function deleteFcmDeviceToken(userId: string, fcmToken: string): number {
  const res = db
    .prepare('DELETE FROM fcm_device_tokens WHERE user_id = ? AND fcm_token = ?')
    .run(userId, fcmToken);
  return Number(res.changes || 0);
}

export function deleteFcmTokensForDevice(userId: string, deviceId: string): number {
  const res = db
    .prepare('DELETE FROM fcm_device_tokens WHERE user_id = ? AND device_id = ?')
    .run(userId, deviceId);
  return Number(res.changes || 0);
}

export function getFcmDeviceIdsForUser(userId: string): Set<string> {
  const rows = db
    .prepare('SELECT DISTINCT device_id FROM fcm_device_tokens WHERE user_id = ? AND device_id IS NOT NULL')
    .all(userId) as { device_id: string }[];
  return new Set(rows.map((r) => r.device_id));
}

export function hasActiveFcmTokensForUser(userId: string): boolean {
  const row = db
    .prepare('SELECT 1 AS ok FROM fcm_device_tokens WHERE user_id = ? LIMIT 1')
    .get(userId) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

export function getUserFcmRegistrationStatus(
  userId: string,
  currentDeviceId?: string | null
): {
  configured: boolean;
  projectId: string;
  packageName: string;
  registeredDevicesCount: number;
  registeredForCurrentDevice: boolean;
} {
  const cfg = getFcmConfigStatus();
  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM fcm_device_tokens WHERE user_id = ?')
    .get(userId) as { cnt: number };

  let registeredForCurrentDevice = false;
  if (currentDeviceId) {
    const devRow = db
      .prepare('SELECT 1 AS ok FROM fcm_device_tokens WHERE user_id = ? AND device_id = ? LIMIT 1')
      .get(userId, currentDeviceId) as { ok?: number } | undefined;
    registeredForCurrentDevice = Boolean(devRow?.ok);
  }

  return {
    ...cfg,
    registeredDevicesCount: Number(countRow?.cnt || 0),
    registeredForCurrentDevice,
  };
}

export function buildFcmDataPayload(payload: PushNotificationPayload): Record<string, string> {
  const eventId = payload.messageId || payload.callId || payload.tag || crypto.randomUUID();
  const data: Record<string, string> = {
    type: payload.type,
    tag: payload.tag || 'p2p-general',
    eventId: `${payload.type}:${eventId}`,
    createdAt: payload.createdAt || new Date().toISOString(),
  };

  if (payload.title) data.title = payload.title.slice(0, 160);
  if (payload.body) data.body = payload.body.slice(0, 240);
  if (payload.url) data.url = payload.url.slice(0, 512);
  if (payload.conversationId) data.conversationId = payload.conversationId;
  if (payload.messageId) data.messageId = payload.messageId;
  if (payload.senderId) data.senderId = payload.senderId;
  if (payload.senderName) data.senderName = payload.senderName.slice(0, 160);
  if (payload.isFile !== undefined) data.isFile = payload.isFile ? 'true' : 'false';
  if (payload.mimeCategory) data.mimeCategory = payload.mimeCategory;
  if (payload.callId) data.callId = payload.callId;
  if (payload.callerId) data.callerId = payload.callerId;
  if (payload.callerName) data.callerName = payload.callerName.slice(0, 160);
  if (payload.callerUsername) data.callerUsername = payload.callerUsername.slice(0, 64);
  if (payload.callerAvatarUrl) data.callerAvatarUrl = payload.callerAvatarUrl.slice(0, 512);
  if (payload.status) data.status = payload.status;

  if (payload.ciphertext && payload.iv && payload.ciphertext.length <= 2800) {
    data.ciphertext = payload.ciphertext;
    data.iv = payload.iv;
    if (payload.senderPublicKey && payload.senderPublicKey.length <= 600) {
      data.senderPublicKey = payload.senderPublicKey;
    }
  }
  if (payload.silent) data.silent = 'true';

  return data;
}

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/mismatched-credential',
]);

export async function sendFcmPushToUser(
  userId: string,
  payload: PushNotificationPayload,
  opts?: {
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    topic?: string;
  }
): Promise<{ sent: number; removed: number }> {
  pruneStaleFcmTokens(false);

  const rows = db
    .prepare('SELECT id, fcm_token, package_name FROM fcm_device_tokens WHERE user_id = ?')
    .all(userId) as { id: string; fcm_token: string; package_name: string }[];

  if (rows.length === 0) return { sent: 0, removed: 0 };

  const fcmCtx = await getFcmMessagingApp();
  if (!fcmCtx) return { sent: 0, removed: 0 };

  // Deduplicate tokens and group by package_name (default com.p2pchats.app)
  const byPackage = new Map<string, string[]>();
  const seenTokens = new Set<string>();
  for (const r of rows) {
    const token = (r.fcm_token || '').trim();
    if (!token || seenTokens.has(token)) continue;
    seenTokens.add(token);
    const pkg = r.package_name || DEFAULT_ANDROID_PACKAGE;
    const list = byPackage.get(pkg) || [];
    list.push(token);
    byPackage.set(pkg, list);
  }

  const data = buildFcmDataPayload(payload);
  const ttlSeconds = Math.max(1, Math.min(2419200, opts?.ttlSeconds ?? 86400));
  const collapseRaw =
    payload.type === 'incoming_call' || payload.type === 'call_cancelled' || payload.type === 'missed_call'
      ? `call_${payload.callId || payload.tag}`
      : payload.tag || 'p2p_msg';
  const collapseKey = collapseRaw.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);

  const messaging = getMessaging(fcmCtx.app);
  let sent = 0;
  let removed = 0;

  for (const [packageName, allTokens] of byPackage.entries()) {
    // FCM sendEachForMulticast supports up to 500 tokens per batch
    for (let i = 0; i < allTokens.length; i += 500) {
      const batchTokens = allTokens.slice(i, i + 500);
      const message: MulticastMessage = {
        tokens: batchTokens,
        // Data-only high-priority payload ensures Android wakes FirebaseMessagingService
        // across foreground, background, and terminated states without OS auto-banner conflicts.
        data,
        android: {
          priority: opts?.urgency === 'low' || opts?.urgency === 'very-low' ? 'normal' : 'high',
          ttl: ttlSeconds * 1000,
          collapseKey,
          restrictedPackageName: packageName,
          directBootOk: true,
        },
      };

      try {
        const batchResp = await messaging.sendEachForMulticast(message);
        sent += batchResp.successCount;

        if (batchResp.failureCount > 0) {
          const deleteStmt = db.prepare('DELETE FROM fcm_device_tokens WHERE fcm_token = ?');
          batchResp.responses.forEach((resp, idx) => {
            if (!resp.success && resp.error?.code && INVALID_FCM_ERROR_CODES.has(resp.error.code)) {
              const badToken = batchTokens[idx];
              if (badToken) {
                const delRes = deleteStmt.run(badToken);
                removed += Number(delRes.changes || 0);
              }
            }
          });
        }
      } catch (err) {
        console.error('FCM multicast send error:', err instanceof Error ? err.message : 'unknown');
      }
    }
  }

  return { sent, removed };
}
