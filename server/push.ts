import crypto from 'node:crypto';
import * as webpush from 'web-push';
import { db } from './db.ts';
import { isBlockedBetween } from './auth.ts';
import {
  persistPlatformSettingsToCloud,
  persistPushSubscriptionToCloud,
  removePushSubscriptionFromCloudByEndpoint,
  removePushSubscriptionsForDeviceFromCloud,
} from './cloudSync.ts';
import { getFcmDeviceIdsForUser, hasActiveFcmTokensForUser, sendFcmPushToUser } from './fcm.ts';

export interface VapidKeyConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushNotificationPayload {
  type: 'message' | 'message_update' | 'incoming_call' | 'missed_call' | 'call_cancelled';
  title?: string;
  body?: string;
  tag: string;
  url?: string;
  conversationId?: string;
  messageId?: string;
  senderId?: string;
  senderName?: string;
  isFile?: boolean;
  mimeCategory?: 'image' | 'document' | null;
  ciphertext?: string;
  iv?: string;
  senderPublicKey?: string;
  silent?: boolean;
  callId?: string;
  callerId?: string;
  callerName?: string;
  callerUsername?: string;
  callerAvatarUrl?: string | null;
  status?: string;
  createdAt?: string;
}

let cachedVapid: VapidKeyConfig | null = null;
let configuredWebPushKey = '';

function sanitizeSubject(raw: string | undefined): string {
  const trimmed = (raw || '').trim();
  if (trimmed.startsWith('mailto:') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  return 'mailto:notifications@p2pchats.app';
}

function getSetting(key: string): string | null {
  const row = db
    .prepare('SELECT value FROM platform_settings WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row?.value ? row.value.trim() : null;
}

function setSetting(key: string, value: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, now);
}

export function getVapidConfig(): VapidKeyConfig {
  const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = sanitizeSubject(process.env.VAPID_SUBJECT);

  if (envPub && envPriv) {
    if (configuredWebPushKey !== `${subject}:${envPub}`) {
      webpush.setVapidDetails(subject, envPub, envPriv);
      configuredWebPushKey = `${subject}:${envPub}`;
    }
    cachedVapid = { publicKey: envPub, privateKey: envPriv, subject };
    return cachedVapid;
  }

  if (cachedVapid) {
    if (configuredWebPushKey !== `${cachedVapid.subject}:${cachedVapid.publicKey}`) {
      webpush.setVapidDetails(cachedVapid.subject, cachedVapid.publicKey, cachedVapid.privateKey);
      configuredWebPushKey = `${cachedVapid.subject}:${cachedVapid.publicKey}`;
    }
    return cachedVapid;
  }

  const dbPub = getSetting('vapid_public_key');
  const dbPriv = getSetting('vapid_private_key');
  if (dbPub && dbPriv) {
    try {
      webpush.setVapidDetails(subject, dbPub, dbPriv);
      configuredWebPushKey = `${subject}:${dbPub}`;
      cachedVapid = { publicKey: dbPub, privateKey: dbPriv, subject };
      return cachedVapid;
    } catch {
      // Regenerate below if stored keys were corrupted
    }
  }

  const generated = webpush.generateVAPIDKeys();
  setSetting('vapid_public_key', generated.publicKey);
  setSetting('vapid_private_key', generated.privateKey);
  void persistPlatformSettingsToCloud().catch(() => {});

  webpush.setVapidDetails(subject, generated.publicKey, generated.privateKey);
  configuredWebPushKey = `${subject}:${generated.publicKey}`;
  cachedVapid = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
  };
  return cachedVapid;
}

export function getVapidPublicKey(): string {
  return getVapidConfig().publicKey;
}

export function resetCachedVapidConfig(): void {
  cachedVapid = null;
  configuredWebPushKey = '';
}

export function upsertPushSubscription(params: {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
  deviceId?: string | null;
}): string {
  const now = new Date().toISOString();
  const existing = db
    .prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?')
    .get(params.endpoint) as { id: string } | undefined;

  const subId = existing?.id || crypto.randomUUID();
  if (existing) {
    db.prepare(
      `UPDATE push_subscriptions
       SET user_id = ?, p256dh = ?, auth = ?, user_agent = ?, device_id = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      params.userId,
      params.p256dh,
      params.auth,
      (params.userAgent || '').slice(0, 300),
      params.deviceId || null,
      now,
      subId
    );
  } else {
    db.prepare(
      `INSERT INTO push_subscriptions (
        id, user_id, endpoint, p256dh, auth, user_agent, device_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      subId,
      params.userId,
      params.endpoint,
      params.p256dh,
      params.auth,
      (params.userAgent || '').slice(0, 300),
      params.deviceId || null,
      now,
      now
    );
  }

  void persistPushSubscriptionToCloud(subId);
  return subId;
}

export function deletePushSubscription(userId: string, endpoint: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(
    userId,
    endpoint
  );
  removePushSubscriptionFromCloudByEndpoint(endpoint);
}

export function deletePushSubscriptionsForDevice(userId: string, deviceId: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND device_id = ?').run(
    userId,
    deviceId
  );
  removePushSubscriptionsForDeviceFromCloud(userId, deviceId);
}

function sanitizeTopic(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  return cleaned.length > 0 ? cleaned : undefined;
}

export async function sendPushNotificationToUser(
  userId: string,
  payload: PushNotificationPayload,
  opts?: {
    ttlSeconds?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    topic?: string;
    fcmOnly?: boolean;
  }
): Promise<{ sent: number; removed: number }> {
  const skipWebPush = Boolean(opts?.fcmOnly || payload.silent || payload.type === 'message_update');
  const rows = skipWebPush
    ? []
    : (db
        .prepare('SELECT id, endpoint, p256dh, auth, user_agent, device_id FROM push_subscriptions WHERE user_id = ?')
        .all(userId) as {
        id: string;
        endpoint: string;
        p256dh: string;
        auth: string;
        user_agent: string;
        device_id: string | null;
      }[]);

  // Deduplicate: skip Web Push on devices that already registered a native Android FCM token
  const fcmDeviceIds = skipWebPush ? new Set<string>() : getFcmDeviceIdsForUser(userId);
  const userHasFcm = !skipWebPush && (fcmDeviceIds.size > 0 || hasActiveFcmTokensForUser(userId));
  const webPushRows = rows.filter((sub) => {
    if (sub.device_id && fcmDeviceIds.has(sub.device_id)) {
      return false;
    }
    if (userHasFcm && sub.user_agent && sub.user_agent.includes('com.p2pchats.app')) {
      return false;
    }
    return true;
  });

  const webPushPromise = (async () => {
    if (skipWebPush || webPushRows.length === 0) return { sent: 0, removed: 0 };

    // Ensure VAPID details are configured before sending
    getVapidConfig();

    // Never include ciphertext, iv, senderPublicKey, or silent flags in browser Web Push payloads
    const {
      ciphertext: _ciphertext,
      iv: _iv,
      senderPublicKey: _senderPublicKey,
      silent: _silent,
      ...webPushPayload
    } = payload;
    const bodyStr = JSON.stringify(webPushPayload);
    const topic = sanitizeTopic(opts?.topic);
    const sendOptions: webpush.RequestOptions = {
      TTL: opts?.ttlSeconds ?? 86400,
      urgency: opts?.urgency ?? 'high',
      ...(topic ? { topic } : {}),
    };

    let sent = 0;
    let removed = 0;

    await Promise.all(
      webPushRows.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            bodyStr,
            sendOptions
          );
          sent += 1;
        } catch (err) {
          const statusCode =
            typeof err === 'object' && err !== null && 'statusCode' in err
              ? Number((err as { statusCode?: number }).statusCode)
              : 0;
          if (statusCode === 404 || statusCode === 410) {
            db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
            removePushSubscriptionFromCloudByEndpoint(sub.endpoint);
            removed += 1;
          }
        }
      })
    );

    return { sent, removed };
  })();

  const fcmPromise = sendFcmPushToUser(userId, payload, opts).catch(() => ({
    sent: 0,
    removed: 0,
  }));

  const [webRes, fcmRes] = await Promise.all([webPushPromise, fcmPromise]);
  return {
    sent: webRes.sent + fcmRes.sent,
    removed: webRes.removed + fcmRes.removed,
  };
}

function isConversationMutedForUser(userId: string, conversationId: string): boolean {
  const pref = db
    .prepare(
      'SELECT is_muted FROM user_conversation_prefs WHERE user_id = ? AND conversation_id = ?'
    )
    .get(userId, conversationId) as { is_muted?: number } | undefined;
  return Boolean(pref?.is_muted);
}

function getSenderDisplayName(userId: string): string {
  const row = db
    .prepare('SELECT display_name, username FROM profiles WHERE id = ?')
    .get(userId) as { display_name?: string; username?: string } | undefined;
  return row?.display_name?.trim() || (row?.username ? `@${row.username}` : 'p2p chats');
}

function getCallerPushMeta(callerId: string): {
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
} {
  const row = db
    .prepare(
      `SELECT p.display_name, p.username, p.avatar_url, s.photo_visibility
       FROM profiles p
       LEFT JOIN user_settings s ON s.user_id = p.id
       WHERE p.id = ?`
    )
    .get(callerId) as
    | {
        display_name?: string;
        username?: string;
        avatar_url?: string | null;
        photo_visibility?: string | null;
      }
    | undefined;

  const displayName = row?.display_name?.trim() || (row?.username ? `@${row.username}` : 'p2p chats');
  const photoAllowed = !row?.photo_visibility || row.photo_visibility === 'everyone';
  const avatarUrl =
    photoAllowed && typeof row?.avatar_url === 'string' && row.avatar_url.startsWith('/')
      ? row.avatar_url
      : null;

  return {
    displayName,
    username: row?.username || null,
    avatarUrl,
  };
}

export async function notifyUserNewMessagePush(params: {
  recipientId: string;
  senderId: string;
  conversationId: string;
  messageId: string;
  isFile: boolean;
  mimeCategory?: 'image' | 'document' | null;
  ciphertext?: string;
  iv?: string;
  senderPublicKey?: object | string;
  createdAt: string;
}): Promise<void> {
  if (!params.recipientId || params.recipientId === params.senderId) return;
  if (isBlockedBetween(params.senderId, params.recipientId)) return;

  const muted = isConversationMutedForUser(params.recipientId, params.conversationId);
  const senderKeyJson =
    typeof params.senderPublicKey === 'string'
      ? params.senderPublicKey
      : params.senderPublicKey
        ? JSON.stringify(params.senderPublicKey)
        : undefined;

  if (muted) {
    await sendPushNotificationToUser(
      params.recipientId,
      {
        type: 'message',
        tag: `p2p-conv-${params.conversationId}`,
        url: `/chats/${params.conversationId}`,
        conversationId: params.conversationId,
        messageId: params.messageId,
        senderId: params.senderId,
        isFile: params.isFile,
        mimeCategory: params.mimeCategory ?? null,
        ciphertext: params.ciphertext,
        iv: params.iv,
        senderPublicKey: senderKeyJson,
        silent: true,
        createdAt: params.createdAt,
      },
      {
        ttlSeconds: 86400,
        urgency: 'high',
        fcmOnly: true,
      }
    );
    return;
  }

  const senderName = getSenderDisplayName(params.senderId);
  const body = params.isFile
    ? params.mimeCategory === 'image'
      ? 'Sent an encrypted photo'
      : 'Sent an encrypted file'
    : 'New encrypted message';

  await sendPushNotificationToUser(
    params.recipientId,
    {
      type: 'message',
      title: senderName,
      body,
      tag: `p2p-conv-${params.conversationId}`,
      url: `/chats/${params.conversationId}`,
      conversationId: params.conversationId,
      messageId: params.messageId,
      senderId: params.senderId,
      senderName,
      isFile: params.isFile,
      mimeCategory: params.mimeCategory ?? null,
      ciphertext: params.ciphertext,
      iv: params.iv,
      senderPublicKey: senderKeyJson,
      createdAt: params.createdAt,
    },
    {
      ttlSeconds: 86400,
      urgency: 'high',
    }
  );
}

export async function notifyUserMessageUpdatePush(params: {
  recipientId: string;
  senderId: string;
  conversationId: string;
  messageId: string;
  updatedAt?: string;
}): Promise<void> {
  if (!params.recipientId || params.recipientId === params.senderId) return;
  if (isBlockedBetween(params.senderId, params.recipientId)) return;

  await sendPushNotificationToUser(
    params.recipientId,
    {
      type: 'message_update',
      tag: `p2p-conv-${params.conversationId}`,
      conversationId: params.conversationId,
      messageId: params.messageId,
      silent: true,
      createdAt: params.updatedAt || new Date().toISOString(),
    },
    {
      ttlSeconds: 86400,
      urgency: 'high',
      fcmOnly: true,
    }
  );
}

export async function notifyUserIncomingCallPush(params: {
  calleeId: string;
  callerId: string;
  conversationId: string;
  callId: string;
  startedAt: string;
}): Promise<void> {
  if (!params.calleeId || params.calleeId === params.callerId) return;
  if (isBlockedBetween(params.callerId, params.calleeId)) return;

  const callerMeta = getCallerPushMeta(params.callerId);
  const topic = `c_${params.callId.replace(/-/g, '').slice(0, 24)}`;
  const urlParams = new URLSearchParams({
    callId: params.callId,
    callerName: callerMeta.displayName.slice(0, 60),
  });
  if (callerMeta.username) {
    urlParams.set('callerUsername', callerMeta.username.slice(0, 40));
  }
  if (callerMeta.avatarUrl && callerMeta.avatarUrl.startsWith('/') && callerMeta.avatarUrl.length <= 180) {
    urlParams.set('callerAvatar', callerMeta.avatarUrl);
  }
  const incomingUrl = `/chats/${params.conversationId}?${urlParams.toString()}`;

  await sendPushNotificationToUser(
    params.calleeId,
    {
      type: 'incoming_call',
      title: callerMeta.displayName,
      body: 'Incoming voice call...',
      tag: `p2p-call-${params.callId}`,
      url: incomingUrl,
      conversationId: params.conversationId,
      callId: params.callId,
      callerId: params.callerId,
      callerName: callerMeta.displayName,
      callerUsername: callerMeta.username || undefined,
      callerAvatarUrl: callerMeta.avatarUrl,
      createdAt: params.startedAt,
    },
    {
      ttlSeconds: 60,
      urgency: 'high',
      topic,
    }
  );
}

export async function notifyUserCallStatusPush(params: {
  calleeId: string;
  callerId: string;
  conversationId: string;
  callId: string;
  status: 'missed' | 'ended' | 'rejected' | 'busy' | 'failed';
  endedAt: string;
}): Promise<void> {
  if (!params.calleeId || params.calleeId === params.callerId) return;

  const callerName = getSenderDisplayName(params.callerId);
  const topic = `c_${params.callId.replace(/-/g, '').slice(0, 24)}`;

  if (params.status === 'missed') {
    await sendPushNotificationToUser(
      params.calleeId,
      {
        type: 'missed_call',
        title: callerName,
        body: 'Missed voice call',
        tag: `p2p-call-${params.callId}`,
        url: `/chats/${params.conversationId}`,
        conversationId: params.conversationId,
        callId: params.callId,
        callerId: params.callerId,
        callerName,
        status: 'missed',
        createdAt: params.endedAt,
      },
      {
        ttlSeconds: 3600,
        urgency: 'high',
        topic,
      }
    );
    return;
  }

  await sendPushNotificationToUser(
    params.calleeId,
    {
      type: 'call_cancelled',
      tag: `p2p-call-${params.callId}`,
      conversationId: params.conversationId,
      callId: params.callId,
      status: params.status,
      createdAt: params.endedAt,
    },
    {
      ttlSeconds: 60,
      urgency: 'high',
      topic,
    }
  );
}
