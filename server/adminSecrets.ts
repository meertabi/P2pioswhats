import { db } from './db.ts';
import { pgDb } from '../src/db/index.ts';
import { platformSettings } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';

export const ADMIN_SECRET_ALLOWED_KEYS = new Set<string>([
  'GEMINI_API_KEY',
  'DEEPL_API_KEY',
  'GROQ_TRANSLATE_API_KEY',
  'A2AGENT_API_KEY',
  'KIRA_API_KEY',
  'KIRA_API_KEY_2',
  'KIRA_API_KEY_3',
  'KIRA_API_KEY_4',
  'KIRA_API_KEY_5',
  'KIRA_API_URL',
  'KIRA_MODEL',
  'NOVA_API_KEY',
  'NOVA_API_KEY_2',
  'NOVA_API_KEY_3',
  'NOVA_API_KEY_4',
  'NOVA_API_KEY_5',
  'NOVA_API_URL',
  'NOVA_MODEL',
  'METERED_API_KEY',
  'METERED_SECRET_KEY',
  'METERED_APP_NAME',
  'METERED_REALTIME_SECRET_KEY',
  'METERED_REALTIME_SK_ID',
  'METERED_REALTIME_SK_SECRET',
  'B2_APPLICATION_KEY_ID',
  'B2_APPLICATION_KEY',
  'B2_BUCKET_ID',
  'B2_BUCKET_NAME',
  'GROQ_API_KEY',
  'DEEPGRAM_API_KEY',
  'GBRAIN_URL',
  'GBRAIN_TOKEN',
  'FIREBASE_FCM_SERVICE_ACCOUNT',
  'VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
]);

const SECRET_PREFIX = 'app_secret_';
let lastRefreshFromCloudAt = 0;
const CLOUD_REFRESH_TTL_MS = 30_000;

/**
 * Loads non-empty app_secret_* overrides from local SQLite platform_settings into process.env.
 * Empty values are ignored (meaning "use AI Studio Secret / env default").
 */
export function applyAdminSecretOverrides(): void {
  try {
    const rows = db
      .prepare(`SELECT key, value FROM platform_settings WHERE key LIKE '${SECRET_PREFIX}%'`)
      .all() as Array<{ key: string; value: string }>;

    for (const row of rows) {
      if (!row.key.startsWith(SECRET_PREFIX)) continue;
      const secretName = row.key.slice(SECRET_PREFIX.length);
      if (!ADMIN_SECRET_ALLOWED_KEYS.has(secretName)) continue;
      const trimmedVal = (row.value || '').trim();
      if (trimmedVal) {
        process.env[secretName] = trimmedVal;
      }
    }
  } catch (err) {
    console.warn('[adminSecrets] Failed to apply admin secret overrides:', err);
  }
}

/**
 * Syncs app_secret_* rows from Cloud SQL into local SQLite if Cloud SQL is configured,
 * then reapplies overrides into process.env. Guarded by a 30s TTL.
 */
export async function refreshAdminSecretsFromCloud(): Promise<void> {
  const now = Date.now();
  if (now - lastRefreshFromCloudAt < CLOUD_REFRESH_TTL_MS) {
    return;
  }
  lastRefreshFromCloudAt = now;

  if (!pgDb) {
    applyAdminSecretOverrides();
    return;
  }

  try {
    // Read app_secret_* rows from Cloud SQL platform_settings
    const cloudRows = await pgDb
      .select({
        key: platformSettings.key,
        value: platformSettings.value,
        updatedAt: platformSettings.updatedAt,
      })
      .from(platformSettings);

    const secretRows = cloudRows.filter((r) => r.key.startsWith(SECRET_PREFIX));

    if (secretRows.length > 0) {
      const stmt = db.prepare(
        'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      );
      db.exec('BEGIN');
      try {
        for (const r of secretRows) {
          stmt.run(r.key, r.value, r.updatedAt);
        }
        db.exec('COMMIT');
      } catch (txErr) {
        db.exec('ROLLBACK');
        throw txErr;
      }
    }

    applyAdminSecretOverrides();
  } catch (err) {
    console.warn('[adminSecrets] Error refreshing secrets from Cloud SQL:', err);
    // Still apply local overrides
    applyAdminSecretOverrides();
  }
}
