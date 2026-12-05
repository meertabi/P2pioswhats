import crypto from 'node:crypto';
import { db } from './db.ts';
import { getPlatformConfig, type PlatformSettingsState } from './config.ts';
import { persistPlatformSettingsToCloud } from './cloudSync.ts';

export const METERED_REALTIME_WS_URL = 'wss://rms.metered.ca/v1';
export const METERED_REALTIME_REST_ORIGIN = 'https://rms.metered.ca';

export function getMeteredRealtimeWsUrl(): string {
  const override = (process.env.METERED_REALTIME_WS_URL || '').trim();
  return override || METERED_REALTIME_WS_URL;
}

export function getMeteredRealtimeRestOrigin(): string {
  const override = (process.env.METERED_REALTIME_REST_ORIGIN || '').trim();
  return override || METERED_REALTIME_REST_ORIGIN;
}

export type MeteredRealtimeWarningLevel = 'ok' | 'alert_80' | 'alert_90' | 'cutoff' | 'unavailable';

export interface MeteredRealtimeConfigSummary {
  skIdConfigured: boolean;
  skSecretConfigured: boolean;
  ready: boolean;
  appId: string | null;
}

export interface MeteredRealtimeUsageStatus {
  available: boolean;
  quotaProtectionActive: boolean;
  messagesUsed: number | null;
  remainingMessages: number | null;
  usagePercent: number | null;
  quotaLimitMsgs: number;
  safetyBufferMsgs: number;
  cutoffMsgs: number;
  concurrentNow: number | null;
  peakConcurrent: number | null;
  overageMessages: number | null;
  planName: string | null;
  planMaxMessagesPerPeriod: number | null;
  periodStartUnix: number | null;
  periodEndUnix: number | null;
  warningLevel: MeteredRealtimeWarningLevel;
  activeAlerts: string[];
  errorReason: string | null;
  checkedAt: string | null;
  lastCycleResetAt: string | null;
  autoDisabledByQuota: boolean;
  cycleAutoResetDetected: boolean;
}

interface MeteredRealtimeUsageApiPayload {
  appId?: unknown;
  periodStartUnix?: unknown;
  periodEndUnix?: unknown;
  concurrentNow?: unknown;
  peakConcurrent?: unknown;
  messagesUsed?: unknown;
  overageMessages?: unknown;
  plan?: {
    name?: unknown;
    maxMessagesPerPeriod?: unknown;
  };
  error?: unknown;
  message?: unknown;
}

let cachedRealtimeUsage: { fetchedAtMs: number; status: MeteredRealtimeUsageStatus } | null = null;
const USAGE_CACHE_TTL_MS = 60 * 1000;
let discoveredAppId: string | null = null;

export function clearMeteredRealtimeUsageCache(): void {
  cachedRealtimeUsage = null;
}

export function resolveMeteredRealtimeEnv(): {
  skId: string;
  skSecret: string;
  appId: string;
  configSummary: MeteredRealtimeConfigSummary;
} {
  let skId = (process.env.METERED_REALTIME_SK_ID || '').trim();
  let skSecret = (process.env.METERED_REALTIME_SK_SECRET || '').trim();

  const combined = (process.env.METERED_REALTIME_SECRET_KEY || '').trim();
  if ((!skId || !skSecret) && combined.includes(':')) {
    const idx = combined.indexOf(':');
    const left = combined.slice(0, idx).trim();
    const right = combined.slice(idx + 1).trim();
    if (!skId && left) skId = left;
    if (!skSecret && right) skSecret = right;
  }

  if (/\s/.test(skId)) skId = '';
  if (/\s/.test(skSecret)) skSecret = '';

  const envAppId = (process.env.METERED_REALTIME_APP_ID || '').trim();
  const appId = envAppId || discoveredAppId || '';

  return {
    skId,
    skSecret,
    appId,
    configSummary: {
      skIdConfigured: Boolean(skId),
      skSecretConfigured: Boolean(skSecret),
      ready: Boolean(skId && skSecret),
      appId: appId || null,
    },
  };
}

function upsertSetting(key: string, value: string, nowIso: string): void {
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(key, value, nowIso);
}

function computeRealtimeAlertsAndLevel(params: {
  messagesUsed: number;
  quotaLimitMsgs: number;
  cutoffMsgs: number;
  warn80Enabled: boolean;
  warn90Enabled: boolean;
}): {
  usagePercent: number;
  remainingMessages: number;
  warningLevel: MeteredRealtimeWarningLevel;
  activeAlerts: string[];
} {
  const { messagesUsed, quotaLimitMsgs, cutoffMsgs, warn80Enabled, warn90Enabled } = params;
  const usagePercent = quotaLimitMsgs > 0 ? Math.max(0, (messagesUsed / quotaLimitMsgs) * 100) : 0;
  const remainingMessages = Math.max(0, quotaLimitMsgs - messagesUsed);
  const activeAlerts: string[] = [];

  if (messagesUsed >= cutoffMsgs) {
    activeAlerts.push(
      `Automatic safety cutoff active (${messagesUsed.toLocaleString()} / ${quotaLimitMsgs.toLocaleString()} msgs; ${cutoffMsgs.toLocaleString()} cutoff reached). Default WebSocket is now active while preserving the safety buffer.`
    );
    return { usagePercent, remainingMessages, warningLevel: 'cutoff', activeAlerts };
  }

  if (warn90Enabled && usagePercent >= 90) {
    activeAlerts.push(
      `90% Realtime quota alert: ${messagesUsed.toLocaleString()} msgs used (${usagePercent.toFixed(1)}% of ${quotaLimitMsgs.toLocaleString()}).`
    );
    return { usagePercent, remainingMessages, warningLevel: 'alert_90', activeAlerts };
  }

  if (warn80Enabled && usagePercent >= 80) {
    activeAlerts.push(
      `80% Realtime quota alert: ${messagesUsed.toLocaleString()} msgs used (${usagePercent.toFixed(1)}% of ${quotaLimitMsgs.toLocaleString()}).`
    );
    return { usagePercent, remainingMessages, warningLevel: 'alert_80', activeAlerts };
  }

  return { usagePercent, remainingMessages, warningLevel: 'ok', activeAlerts };
}

export function getRealtimeCutoffMsgs(cfg: PlatformSettingsState): number {
  const safetyBuffer = Math.min(cfg.meterRtBufferMsgs, Math.max(0, cfg.meterRtQuotaMsgs - 1));
  return Math.max(1, cfg.meterRtQuotaMsgs - safetyBuffer);
}

export function resolveEffectiveRealtimeTransport(cfg: PlatformSettingsState): {
  activeTransport: 'metered' | 'websocket';
  fallbackReason: string | null;
} {
  const { configSummary } = resolveMeteredRealtimeEnv();

  if (!cfg.meteredRealtimeEnabled) {
    return {
      activeTransport: 'websocket',
      fallbackReason: 'Metered Realtime is turned OFF by administrator.',
    };
  }
  if (cfg.realtimeForceWebsocket) {
    return {
      activeTransport: 'websocket',
      fallbackReason: 'Manually switched to Default WebSocket by administrator.',
    };
  }
  if (cfg.meterRtAutoDisabledByQuota) {
    return {
      activeTransport: 'websocket',
      fallbackReason: `Automatic 95% quota cutoff reached (${getRealtimeCutoffMsgs(cfg).toLocaleString()} msgs).`,
    };
  }
  if (!configSummary.ready) {
    return {
      activeTransport: 'websocket',
      fallbackReason: 'METERED_REALTIME_SK_ID / METERED_REALTIME_SK_SECRET not configured on server.',
    };
  }

  return {
    activeTransport: 'metered',
    fallbackReason: null,
  };
}

export async function getMeteredRealtimeUsageStatus(options?: {
  forceRefresh?: boolean;
  onQuotaStateChanged?: () => void;
}): Promise<MeteredRealtimeUsageStatus> {
  const forceRefresh = Boolean(options?.forceRefresh);
  if (
    !forceRefresh &&
    cachedRealtimeUsage &&
    Date.now() - cachedRealtimeUsage.fetchedAtMs < USAGE_CACHE_TTL_MS
  ) {
    return cachedRealtimeUsage.status;
  }

  const cfg = getPlatformConfig();
  const quotaLimitMsgs = cfg.meterRtQuotaMsgs;
  const safetyBufferMsgs = Math.min(cfg.meterRtBufferMsgs, Math.max(0, quotaLimitMsgs - 1));
  const cutoffMsgs = Math.max(1, quotaLimitMsgs - safetyBufferMsgs);

  const { skId, skSecret } = resolveMeteredRealtimeEnv();

  if (!skId || !skSecret) {
    const status: MeteredRealtimeUsageStatus = {
      available: false,
      quotaProtectionActive: false,
      messagesUsed: null,
      remainingMessages: null,
      usagePercent: null,
      quotaLimitMsgs,
      safetyBufferMsgs,
      cutoffMsgs,
      concurrentNow: null,
      peakConcurrent: null,
      overageMessages: null,
      planName: null,
      planMaxMessagesPerPeriod: null,
      periodStartUnix: cfg.meterRtLastPeriodStart,
      periodEndUnix: cfg.meterRtLastPeriodEnd,
      warningLevel: 'unavailable',
      activeAlerts: [],
      errorReason:
        'METERED_REALTIME_SK_ID and METERED_REALTIME_SK_SECRET are not configured on the server.',
      checkedAt: cfg.meterRtLastCheckedAt,
      lastCycleResetAt: cfg.meterRtLastCycleResetAt,
      autoDisabledByQuota: cfg.meterRtAutoDisabledByQuota,
      cycleAutoResetDetected: false,
    };
    cachedRealtimeUsage = { fetchedAtMs: Date.now(), status };
    return status;
  }

  try {
    const endpoint = new URL('/v1/usage', getMeteredRealtimeRestOrigin());
    const resp = await fetch(endpoint.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${skId}:${skSecret}`,
      },
      signal: AbortSignal.timeout(5000),
    });

    const bodyText = await resp.text();
    let payload: MeteredRealtimeUsageApiPayload | null = null;
    try {
      payload = JSON.parse(bodyText) as MeteredRealtimeUsageApiPayload;
    } catch {
      payload = null;
    }

    if (
      !resp.ok ||
      !payload ||
      typeof payload.messagesUsed !== 'number' ||
      !Number.isFinite(payload.messagesUsed)
    ) {
      const apiReason =
        payload && (typeof payload.error === 'string' || typeof payload.message === 'string')
          ? String(payload.error || payload.message)
          : `HTTP ${resp.status}`;
      const status: MeteredRealtimeUsageStatus = {
        available: false,
        quotaProtectionActive: false,
        messagesUsed: null,
        remainingMessages: null,
        usagePercent: null,
        quotaLimitMsgs,
        safetyBufferMsgs,
        cutoffMsgs,
        concurrentNow: null,
        peakConcurrent: null,
        overageMessages: null,
        planName: null,
        planMaxMessagesPerPeriod: null,
        periodStartUnix: cfg.meterRtLastPeriodStart,
        periodEndUnix: cfg.meterRtLastPeriodEnd,
        warningLevel: 'unavailable',
        activeAlerts: [],
        errorReason: `Metered Realtime usage API request failed (${apiReason}).`,
        checkedAt: cfg.meterRtLastCheckedAt,
        lastCycleResetAt: cfg.meterRtLastCycleResetAt,
        autoDisabledByQuota: cfg.meterRtAutoDisabledByQuota,
        cycleAutoResetDetected: false,
      };
      cachedRealtimeUsage = { fetchedAtMs: Date.now(), status };
      return status;
    }

    if (typeof payload.appId === 'string' && payload.appId.trim()) {
      discoveredAppId = payload.appId.trim();
    }

    const messagesUsed = Math.max(0, Math.floor(payload.messagesUsed));
    const periodStartUnix =
      typeof payload.periodStartUnix === 'number' && Number.isFinite(payload.periodStartUnix)
        ? Math.floor(payload.periodStartUnix)
        : null;
    const periodEndUnix =
      typeof payload.periodEndUnix === 'number' && Number.isFinite(payload.periodEndUnix)
        ? Math.floor(payload.periodEndUnix)
        : null;
    const concurrentNow =
      typeof payload.concurrentNow === 'number' && Number.isFinite(payload.concurrentNow)
        ? Math.max(0, Math.floor(payload.concurrentNow))
        : null;
    const peakConcurrent =
      typeof payload.peakConcurrent === 'number' && Number.isFinite(payload.peakConcurrent)
        ? Math.max(0, Math.floor(payload.peakConcurrent))
        : null;
    const overageMessages =
      typeof payload.overageMessages === 'number' && Number.isFinite(payload.overageMessages)
        ? Math.max(0, Math.floor(payload.overageMessages))
        : 0;
    const planName =
      payload.plan && typeof payload.plan.name === 'string' ? payload.plan.name : null;
    const planMaxMessagesPerPeriod =
      payload.plan &&
      typeof payload.plan.maxMessagesPerPeriod === 'number' &&
      Number.isFinite(payload.plan.maxMessagesPerPeriod)
        ? Math.floor(payload.plan.maxMessagesPerPeriod)
        : null;

    const nowIso = new Date().toISOString();
    const prevUsageMsgs = cfg.meterRtLastUsageMsgs;
    const prevPeriodStart = cfg.meterRtLastPeriodStart;
    const wasAutoDisabled = cfg.meterRtAutoDisabledByQuota;

    let cycleAutoResetDetected = false;
    let nextAutoDisabled = wasAutoDisabled;
    let lastCycleResetAt = cfg.meterRtLastCycleResetAt;

    const newBillingPeriodStarted =
      periodStartUnix !== null && prevPeriodStart !== null && periodStartUnix > prevPeriodStart;

    if (messagesUsed >= cutoffMsgs) {
      nextAutoDisabled = true;
    } else if (
      newBillingPeriodStarted ||
      wasAutoDisabled ||
      (prevUsageMsgs !== null && messagesUsed + 25 < prevUsageMsgs)
    ) {
      nextAutoDisabled = false;
      cycleAutoResetDetected = true;
      lastCycleResetAt = nowIso;
    }

    upsertSetting('meter_rt_last_usage_msgs', String(messagesUsed), nowIso);
    upsertSetting('meter_rt_last_checked_at', nowIso, nowIso);
    if (periodStartUnix !== null) {
      upsertSetting('meter_rt_last_period_start', String(periodStartUnix), nowIso);
    }
    if (periodEndUnix !== null) {
      upsertSetting('meter_rt_last_period_end', String(periodEndUnix), nowIso);
    }
    if (nextAutoDisabled !== wasAutoDisabled) {
      upsertSetting('meter_rt_auto_disabled_by_quota', nextAutoDisabled ? 'true' : 'false', nowIso);
    }
    if (cycleAutoResetDetected) {
      upsertSetting('meter_rt_last_cycle_reset_at', nowIso, nowIso);
    }

    void persistPlatformSettingsToCloud().catch(() => {});
    if (nextAutoDisabled !== wasAutoDisabled || cycleAutoResetDetected) {
      options?.onQuotaStateChanged?.();
    }

    const { usagePercent, remainingMessages, warningLevel, activeAlerts } =
      computeRealtimeAlertsAndLevel({
        messagesUsed,
        quotaLimitMsgs,
        cutoffMsgs,
        warn80Enabled: cfg.meterRtWarn80Enabled,
        warn90Enabled: cfg.meterRtWarn90Enabled,
      });

    const status: MeteredRealtimeUsageStatus = {
      available: true,
      quotaProtectionActive: true,
      messagesUsed,
      remainingMessages,
      usagePercent,
      quotaLimitMsgs,
      safetyBufferMsgs,
      cutoffMsgs,
      concurrentNow,
      peakConcurrent,
      overageMessages,
      planName,
      planMaxMessagesPerPeriod,
      periodStartUnix,
      periodEndUnix,
      warningLevel,
      activeAlerts,
      errorReason: null,
      checkedAt: nowIso,
      lastCycleResetAt,
      autoDisabledByQuota: nextAutoDisabled,
      cycleAutoResetDetected,
    };

    cachedRealtimeUsage = { fetchedAtMs: Date.now(), status };
    return status;
  } catch (err) {
    const status: MeteredRealtimeUsageStatus = {
      available: false,
      quotaProtectionActive: false,
      messagesUsed: null,
      remainingMessages: null,
      usagePercent: null,
      quotaLimitMsgs,
      safetyBufferMsgs,
      cutoffMsgs,
      concurrentNow: null,
      peakConcurrent: null,
      overageMessages: null,
      planName: null,
      planMaxMessagesPerPeriod: null,
      periodStartUnix: cfg.meterRtLastPeriodStart,
      periodEndUnix: cfg.meterRtLastPeriodEnd,
      warningLevel: 'unavailable',
      activeAlerts: [],
      errorReason: `Unable to reach Metered Realtime usage API (${err instanceof Error ? err.message : 'network error'}).`,
      checkedAt: cfg.meterRtLastCheckedAt,
      lastCycleResetAt: cfg.meterRtLastCycleResetAt,
      autoDisabledByQuota: cfg.meterRtAutoDisabledByQuota,
      cycleAutoResetDetected: false,
    };
    cachedRealtimeUsage = { fetchedAtMs: Date.now(), status };
    return status;
  }
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

export function buildConversationRealtimeChannel(conversationId: string): string {
  const { appId } = resolveMeteredRealtimeEnv();
  return appId ? `${appId}/conv_${conversationId}` : `conv_${conversationId}`;
}

export function mintMeteredRealtimeJwt(params: {
  userId: string;
  channels: string[];
  expiresInSec?: number;
}): { token: string; expiresAt: string } | null {
  const { skId, skSecret } = resolveMeteredRealtimeEnv();
  if (!skId || !skSecret) return null;

  const ttlSec = Math.max(60, Math.min(3600, params.expiresInSec ?? 1800));
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + ttlSec;

  const header = {
    alg: 'HS256',
    typ: 'JWT',
    kid: skId,
  };

  const payload = {
    sub: params.userId,
    channels: params.channels,
    permissions: ['publish', 'subscribe', 'presence'],
    peerMetadata: { userId: params.userId },
    iat: nowSec,
    exp: expSec,
  };

  const encodedHeader = toBase64Url(JSON.stringify(header));
  const encodedPayload = toBase64Url(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.createHmac('sha256', skSecret).update(signingInput).digest('base64url');

  return {
    token: `${signingInput}.${signature}`,
    expiresAt: new Date(expSec * 1000).toISOString(),
  };
}
