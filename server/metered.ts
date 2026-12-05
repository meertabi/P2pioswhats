import { db } from './db.ts';
import { getPlatformConfig } from './config.ts';
import { persistPlatformSettingsToCloud } from './cloudSync.ts';

export const FALLBACK_FREE_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export type MeteredWarningLevel = 'ok' | 'alert_80' | 'alert_90' | 'cutoff' | 'unavailable';

export interface MeteredUsageStatus {
  available: boolean;
  quotaProtectionActive: boolean;
  usageInGb: number | null;
  lastKnownUsageGb: number | null;
  isStale: boolean;
  remainingGb: number | null;
  usagePercent: number | null;
  quotaLimitGb: number;
  safetyBufferGb: number;
  cutoffGb: number;
  meteredReportedQuotaGb: number | null;
  overageInGb: number | null;
  warningLevel: MeteredWarningLevel;
  activeAlerts: string[];
  errorReason: string | null;
  checkedAt: string | null;
  lastCycleResetAt: string | null;
  cyclePeriodLabel: string | null;
  autoDisabledByQuota: boolean;
  cycleAutoResetDetected: boolean;
}

export interface MeteredConfigSummary {
  appConfigured: boolean;
  apiKeyConfigured: boolean;
  secretKeyConfigured: boolean;
  appHost: string | null;
  credentialLabel: string;
}

interface MeteredUsageApiPayload {
  quotaInGB?: unknown;
  usageInGB?: unknown;
  overageInGB?: unknown;
  cycleStartDate?: unknown;
  billingCycleStart?: unknown;
  billing_cycle_start?: unknown;
  nextResetDate?: unknown;
  resetDate?: unknown;
  periodStart?: unknown;
  periodEnd?: unknown;
  message?: unknown;
  reason?: unknown;
}

const USAGE_CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute server cache to avoid per-call polling
const USAGE_POLL_INTERVAL_MS = 5 * 60 * 1000;

let cachedUsage: { fetchedAtMs: number; status: MeteredUsageStatus } | null = null;
let inFlightUsageFetch: Promise<MeteredUsageStatus> | null = null;
let usagePollerTimer: NodeJS.Timeout | null = null;

export function clearMeteredUsageCache(): void {
  cachedUsage = null;
}

function sanitizeMeteredErrorText(raw: string, secrets: string[]): string {
  let clean = raw
    .replace(/([?&](?:secretKey|apiKey)=)[^&\s]+/gi, '$1[REDACTED]')
    .trim();
  for (const s of secrets) {
    if (s && s.length >= 6 && clean.includes(s)) {
      clean = clean.split(s).join('[REDACTED]');
    }
  }
  return clean.slice(0, 260);
}

export function resolveMeteredEnv(): {
  meteredHost: string;
  apiKey: string;
  secretKey: string;
  credentialLabel: string;
  configSummary: MeteredConfigSummary;
} {
  const rawAppName = (process.env.METERED_APP_NAME || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();

  const candidateHost = rawAppName
    ? rawAppName.endsWith('.metered.live')
      ? rawAppName
      : `${rawAppName}.metered.live`
    : '';

  const meteredHost = /^[a-z0-9-]+\.metered\.live$/.test(candidateHost) ? candidateHost : '';
  const rawApiKey = (process.env.METERED_API_KEY || '').trim();
  const apiKey = rawApiKey.length > 0 && !/\s/.test(rawApiKey) ? rawApiKey : '';

  const rawSecretKey = (process.env.METERED_SECRET_KEY || '').trim();
  const secretKey = rawSecretKey.length > 0 && !/\s/.test(rawSecretKey) ? rawSecretKey : '';

  const rawLabel = (process.env.METERED_TURN_CREDENTIAL_LABEL || 'p2p-chats-turn').trim();
  const credentialLabel = /^[a-zA-Z0-9._-]{1,64}$/.test(rawLabel) ? rawLabel : 'p2p-chats-turn';

  return {
    meteredHost,
    apiKey,
    secretKey,
    credentialLabel,
    configSummary: {
      appConfigured: Boolean(meteredHost),
      apiKeyConfigured: Boolean(apiKey),
      secretKeyConfigured: Boolean(secretKey),
      appHost: meteredHost || null,
      credentialLabel,
    },
  };
}

function upsertSetting(key: string, value: string, nowIso: string): void {
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(key, value, nowIso);
}

function extractCycleKey(payload: MeteredUsageApiPayload): string | null {
  const fields = [
    payload.cycleStartDate,
    payload.billingCycleStart,
    payload.billing_cycle_start,
    payload.periodStart,
    payload.nextResetDate,
    payload.resetDate,
  ];
  for (const f of fields) {
    if (typeof f === 'string' && f.trim().length > 0 && f.trim().length <= 120) {
      return f.trim();
    }
    if (typeof f === 'number' && Number.isFinite(f) && f > 0) {
      return String(f);
    }
  }
  return null;
}

function computeAlertsAndLevel(params: {
  usageInGb: number;
  overageInGb: number;
  quotaLimitGb: number;
  cutoffGb: number;
  warn80Enabled: boolean;
  warn90Enabled: boolean;
}): {
  usagePercent: number;
  remainingGb: number;
  warningLevel: MeteredWarningLevel;
  activeAlerts: string[];
} {
  const { usageInGb, overageInGb, quotaLimitGb, cutoffGb, warn80Enabled, warn90Enabled } = params;
  const usagePercent = quotaLimitGb > 0 ? Math.max(0, (usageInGb / quotaLimitGb) * 100) : 0;
  const remainingGb = Math.max(0, Number((quotaLimitGb - usageInGb).toFixed(4)));
  const activeAlerts: string[] = [];

  if (usageInGb >= cutoffGb || overageInGb > 0) {
    activeAlerts.push(
      `Automatic safety cutoff triggered (${usageInGb.toFixed(2)} GB / ${quotaLimitGb} GB; ${cutoffGb} GB threshold reached). TURN relay is disabled for new calls while direct STUN calls continue.`
    );
    return { usagePercent, remainingGb, warningLevel: 'cutoff', activeAlerts };
  }

  if (warn90Enabled && usagePercent >= 90) {
    activeAlerts.push(
      `90% TURN quota alert: ${usageInGb.toFixed(2)} GB used (${usagePercent.toFixed(1)}% of ${quotaLimitGb} GB).`
    );
    return { usagePercent, remainingGb, warningLevel: 'alert_90', activeAlerts };
  }

  if (warn80Enabled && usagePercent >= 80) {
    activeAlerts.push(
      `80% TURN quota alert: ${usageInGb.toFixed(2)} GB used (${usagePercent.toFixed(1)}% of ${quotaLimitGb} GB).`
    );
    return { usagePercent, remainingGb, warningLevel: 'alert_80', activeAlerts };
  }

  return { usagePercent, remainingGb, warningLevel: 'ok', activeAlerts };
}

function buildUnavailableStatus(params: {
  errorReason: string;
  quotaLimitGb: number;
  safetyBufferGb: number;
  cutoffGb: number;
}): MeteredUsageStatus {
  const cfg = getPlatformConfig();
  return {
    available: false,
    quotaProtectionActive: false,
    usageInGb: null,
    lastKnownUsageGb: cfg.turnLastUsageGb,
    isStale: cfg.turnLastUsageGb !== null || Boolean(cfg.turnLastCheckedAt),
    remainingGb: null,
    usagePercent: null,
    quotaLimitGb: params.quotaLimitGb,
    safetyBufferGb: params.safetyBufferGb,
    cutoffGb: params.cutoffGb,
    meteredReportedQuotaGb: null,
    overageInGb: null,
    warningLevel: 'unavailable',
    activeAlerts: [],
    errorReason: params.errorReason,
    checkedAt: cfg.turnLastCheckedAt,
    lastCycleResetAt: cfg.turnLastCycleResetAt,
    cyclePeriodLabel: cfg.turnLastCycleKey,
    autoDisabledByQuota: cfg.turnAutoDisabledByQuota,
    cycleAutoResetDetected: false,
  };
}

async function performMeteredUsageFetch(options?: {
  onQuotaStateChanged?: () => void;
}): Promise<MeteredUsageStatus> {
  const cfg = getPlatformConfig();
  const quotaLimitGb = cfg.turnQuotaGb;
  const safetyBufferGb = Math.min(cfg.turnSafetyBufferGb, Math.max(0, quotaLimitGb - 1));
  const cutoffGb = Math.max(1, quotaLimitGb - safetyBufferGb);

  const { meteredHost, secretKey, apiKey } = resolveMeteredEnv();
  const secretsToRedact = [secretKey, apiKey].filter(Boolean);

  if (!meteredHost) {
    const status = buildUnavailableStatus({
      errorReason: 'METERED_APP_NAME is not configured on the server.',
      quotaLimitGb,
      safetyBufferGb,
      cutoffGb,
    });
    cachedUsage = { fetchedAtMs: Date.now(), status };
    return status;
  }

  if (!secretKey) {
    const status = buildUnavailableStatus({
      errorReason:
        'METERED_SECRET_KEY is not configured on the server. Metered /api/v1/turn/current_usage requires the Metered Dashboard Secret Key.',
      quotaLimitGb,
      safetyBufferGb,
      cutoffGb,
    });
    cachedUsage = { fetchedAtMs: Date.now(), status };
    return status;
  }

  try {
    const endpoint = new URL('/api/v1/turn/current_usage', `https://${meteredHost}`);
    endpoint.searchParams.set('secretKey', secretKey);

    const resp = await fetch(endpoint.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });

    const bodyText = await resp.text();
    let payload: MeteredUsageApiPayload | null = null;
    try {
      payload = JSON.parse(bodyText) as MeteredUsageApiPayload;
    } catch {
      payload = null;
    }

    if (
      !resp.ok ||
      !payload ||
      typeof payload.usageInGB !== 'number' ||
      !Number.isFinite(payload.usageInGB) ||
      payload.usageInGB < 0
    ) {
      const apiReasonRaw =
        payload && (typeof payload.reason === 'string' || typeof payload.message === 'string')
          ? String(payload.reason || payload.message)
          : `HTTP ${resp.status}`;
      const apiReason = sanitizeMeteredErrorText(apiReasonRaw, secretsToRedact) || `HTTP ${resp.status}`;
      const status = buildUnavailableStatus({
        errorReason: `Metered usage API returned an error or unavailable response (${apiReason}).`,
        quotaLimitGb,
        safetyBufferGb,
        cutoffGb,
      });
      cachedUsage = { fetchedAtMs: Date.now(), status };
      return status;
    }

    const usageInGb = Math.max(0, Number(payload.usageInGB));
    const meteredReportedQuotaGb =
      typeof payload.quotaInGB === 'number' && Number.isFinite(payload.quotaInGB)
        ? Number(payload.quotaInGB)
        : null;
    const overageInGb =
      typeof payload.overageInGB === 'number' && Number.isFinite(payload.overageInGB)
        ? Math.max(0, Number(payload.overageInGB))
        : 0;
    const cycleKey = extractCycleKey(payload);

    const nowIso = new Date().toISOString();
    const prevUsageGb = cfg.turnLastUsageGb;
    const prevCycleKey = cfg.turnLastCycleKey;
    const wasAutoDisabled = cfg.turnAutoDisabledByQuota;

    let cycleAutoResetDetected = false;
    let nextAutoDisabled = wasAutoDisabled;
    let lastCycleResetAt = cfg.turnLastCycleResetAt;

    const hitCutoff = usageInGb >= cutoffGb || overageInGb > 0;
    if (hitCutoff) {
      nextAutoDisabled = true;
    } else {
      const providerCycleChanged = Boolean(cycleKey && prevCycleKey && cycleKey !== prevCycleKey);
      const confirmedUsageResetDrop =
        prevUsageGb !== null &&
        prevUsageGb >= 1 &&
        usageInGb <= Math.max(0.5, prevUsageGb * 0.25);

      if (providerCycleChanged || confirmedUsageResetDrop) {
        nextAutoDisabled = false;
        cycleAutoResetDetected = true;
        lastCycleResetAt = nowIso;
      } else if (wasAutoDisabled && prevUsageGb === null && usageInGb <= cutoffGb * 0.5) {
        nextAutoDisabled = false;
        cycleAutoResetDetected = true;
        lastCycleResetAt = nowIso;
      }
    }

    upsertSetting('turn_last_usage_gb', String(usageInGb), nowIso);
    upsertSetting('turn_last_checked_at', nowIso, nowIso);
    if (cycleKey && cycleKey !== prevCycleKey) {
      upsertSetting('turn_last_cycle_key', cycleKey, nowIso);
    }
    if (nextAutoDisabled !== wasAutoDisabled) {
      upsertSetting('turn_auto_disabled_by_quota', nextAutoDisabled ? 'true' : 'false', nowIso);
    }
    if (cycleAutoResetDetected) {
      upsertSetting('turn_last_cycle_reset_at', nowIso, nowIso);
    }

    void persistPlatformSettingsToCloud().catch(() => {});
    if (nextAutoDisabled !== wasAutoDisabled || cycleAutoResetDetected) {
      options?.onQuotaStateChanged?.();
    }

    const { usagePercent, remainingGb, warningLevel, activeAlerts } = computeAlertsAndLevel({
      usageInGb,
      overageInGb,
      quotaLimitGb,
      cutoffGb,
      warn80Enabled: cfg.turnWarn80Enabled,
      warn90Enabled: cfg.turnWarn90Enabled,
    });

    const status: MeteredUsageStatus = {
      available: true,
      quotaProtectionActive: true,
      usageInGb,
      lastKnownUsageGb: usageInGb,
      isStale: false,
      remainingGb,
      usagePercent,
      quotaLimitGb,
      safetyBufferGb,
      cutoffGb,
      meteredReportedQuotaGb,
      overageInGb,
      warningLevel,
      activeAlerts,
      errorReason: null,
      checkedAt: nowIso,
      lastCycleResetAt,
      cyclePeriodLabel: cycleKey || cfg.turnLastCycleKey,
      autoDisabledByQuota: nextAutoDisabled,
      cycleAutoResetDetected,
    };

    cachedUsage = { fetchedAtMs: Date.now(), status };
    return status;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'network error';
    const safeMsg = sanitizeMeteredErrorText(rawMsg, secretsToRedact) || 'network error';
    const status = buildUnavailableStatus({
      errorReason: `Unable to reach Metered usage API (${safeMsg}).`,
      quotaLimitGb,
      safetyBufferGb,
      cutoffGb,
    });
    cachedUsage = { fetchedAtMs: Date.now(), status };
    return status;
  }
}

export async function getMeteredUsageStatus(options?: {
  forceRefresh?: boolean;
  onQuotaStateChanged?: () => void;
}): Promise<MeteredUsageStatus> {
  const forceRefresh = Boolean(options?.forceRefresh);
  if (!forceRefresh && cachedUsage && Date.now() - cachedUsage.fetchedAtMs < USAGE_CACHE_TTL_MS) {
    return cachedUsage.status;
  }

  if (inFlightUsageFetch) {
    return inFlightUsageFetch;
  }

  inFlightUsageFetch = performMeteredUsageFetch({
    onQuotaStateChanged: options?.onQuotaStateChanged,
  }).finally(() => {
    inFlightUsageFetch = null;
  });

  return inFlightUsageFetch;
}

export function isQuotaCutoffCurrentlyActive(usage?: MeteredUsageStatus | null): boolean {
  const cfg = getPlatformConfig();
  if (cfg.turnAutoDisabledByQuota) return true;
  if (usage?.warningLevel === 'cutoff') return true;
  if (usage?.available && usage.usageInGb !== null) {
    if (usage.usageInGb >= usage.cutoffGb || (usage.overageInGb ?? 0) > 0) {
      return true;
    }
  }
  return false;
}

export function startMeteredTurnUsagePoller(onQuotaStateChanged?: () => void): void {
  if (usagePollerTimer) return;
  const runPoll = () => {
    const cfg = getPlatformConfig();
    const { meteredHost, secretKey } = resolveMeteredEnv();
    if (!cfg.voiceCallsEnabled || !meteredHost || !secretKey) return;
    void getMeteredUsageStatus({ forceRefresh: true, onQuotaStateChanged }).catch(() => {});
  };

  // Delay initial poll slightly after startup hydration, then poll every 5 minutes
  const initialTimer = setTimeout(runPoll, 15 * 1000);
  initialTimer.unref();

  usagePollerTimer = setInterval(runPoll, USAGE_POLL_INTERVAL_MS);
  usagePollerTimer.unref();
}

export function stopMeteredTurnUsagePoller(): void {
  if (usagePollerTimer) {
    clearInterval(usagePollerTimer);
    usagePollerTimer = null;
  }
}

export async function fetchMeteredIceServers(): Promise<{
  iceServers: RTCIceServer[];
  hasTurnRelay: boolean;
  relayMode: 'stun-only' | 'turn-metered';
  meteredError: string | null;
}> {
  const { meteredHost, apiKey, secretKey } = resolveMeteredEnv();
  if (!meteredHost || !apiKey) {
    return {
      iceServers: [...FALLBACK_FREE_STUN_SERVERS],
      hasTurnRelay: false,
      relayMode: 'stun-only',
      meteredError: !meteredHost
        ? 'METERED_APP_NAME is not configured.'
        : 'METERED_API_KEY is not configured.',
    };
  }

  try {
    const endpoint = new URL('/api/v1/turn/credentials', `https://${meteredHost}`);
    endpoint.searchParams.set('apiKey', apiKey);

    const resp = await fetch(endpoint.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4500),
    });

    if (resp.ok) {
      const payload = (await resp.json()) as unknown;
      if (Array.isArray(payload)) {
        const validServers = payload.filter((entry): entry is RTCIceServer => {
          if (!entry || typeof entry !== 'object') return false;
          const urls = (entry as RTCIceServer).urls;
          if (typeof urls === 'string') return urls.trim().length > 0;
          if (Array.isArray(urls)) {
            return urls.length > 0 && urls.every((u) => typeof u === 'string' && u.trim().length > 0);
          }
          return false;
        });

        if (validServers.length > 0) {
          const hasStunEntry = validServers.some((s) => {
            const list = Array.isArray(s.urls) ? s.urls : [s.urls];
            return list.some((u) => typeof u === 'string' && u.startsWith('stun:'));
          });
          const hasTurnEntry = validServers.some((s) => {
            const list = Array.isArray(s.urls) ? s.urls : [s.urls];
            return list.some(
              (u) => typeof u === 'string' && (u.startsWith('turn:') || u.startsWith('turns:'))
            );
          });

          return {
            iceServers: hasStunEntry ? validServers : [...validServers, ...FALLBACK_FREE_STUN_SERVERS],
            hasTurnRelay: hasTurnEntry,
            relayMode: hasTurnEntry ? 'turn-metered' : 'stun-only',
            meteredError: null,
          };
        }
      }
    }

    return {
      iceServers: [...FALLBACK_FREE_STUN_SERVERS],
      hasTurnRelay: false,
      relayMode: 'stun-only',
      meteredError: sanitizeMeteredErrorText(`Metered credentials API returned HTTP ${resp.status}.`, [
        apiKey,
        secretKey,
      ]),
    };
  } catch {
    return {
      iceServers: [...FALLBACK_FREE_STUN_SERVERS],
      hasTurnRelay: false,
      relayMode: 'stun-only',
      meteredError: 'Metered credentials API request timed out or failed.',
    };
  }
}
