import crypto from 'node:crypto';
import dns from 'node:dns';
import { db } from './db.ts';
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { getDefaultTranslationPrompt, getDefaultGlossaryPrompt } from './translateEngineConfig.ts';

export type CustomProviderType = 'openai_compatible' | 'anthropic' | 'gemini';

export interface CustomEngineKey {
  id: string;
  label: string;
  encrypted: string;
  last4: string;
  enabled: boolean;
  addedAt: string;
  lastUsedAt: string | null;
  lastError: string | null;
  disabledUntil: number | null;
}

export interface CustomEngine {
  id: string;                    // custom_<slug>, immutable
  adminName: string;             // shown in admin only
  publicName: string;            // shown to users, 1-40 chars
  description: string;           // admin notes, max 500
  status: 'draft' | 'live' | 'disabled';
  provider: CustomProviderType;
  baseUrl: string;
  keys: CustomEngineKey[];
  keyStrategy: 'failover' | 'round_robin';
  model: string;                 // required
  fallbackModels: string[];      // max 6
  stream: boolean;               // default true
  jsonMode: boolean;             // send response_format {type:'json_object'} (openai_compatible only)
  temperature: number | null;    // default 0.3
  maxTokens: number | null;
  reasoningEffort: 'low' | 'medium' | 'high' | null;
  stripThinking: boolean;        // default true: remove <think>…</think> from content
  extraHeaders: Record<string, string>;
  extraBody: Record<string, unknown>;
  concurrency: number;           // 1–8, default 2
  batchParagraphs: number;       // 1–5, default 3
  batchMaxChars: number;         // 500–4000, default 2000
  connectTimeoutMs: number;      // default 30000
  totalTimeoutMs: number;        // default 300000
  maxRetries: number;            // 1–6, default 3
  requestsPerMinute: number | null;
  dailyRequestCap: number | null;
  translationPrompt: string;     // '' = Poop default template
  glossaryPrompt: string;        // '' = Poop default Pass-1 prompt
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  lastTestAt?: string | null;
  lastTestOk?: boolean | null;
}

export interface CustomEngineStats {
  requestsToday: number;
  requestsTotal: number;
  failuresByClass: Record<string, number>;
  averageLatencyMs: number;
  totalLatencySumMs: number;
  promptTokens: number;
  completionTokens: number;
  recentErrors: Array<{
    time: string;
    errorClass: string;
    status: number | null;
    message: string;
  }>;
  lastResetAt: string;
  lastDayResetDate: string; // YYYY-MM-DD in Asia/Karachi
}

export interface EnginePreset {
  id: string;
  name: string;
  provider: CustomProviderType;
  baseUrl: string;
  suggestedModel: string;
  extraHeaders?: Record<string, string>;
  concurrency?: number;
  maxRetries?: number;
}

export const ENGINE_PRESETS: EnginePreset[] = [
  {
    id: 'nova_subq',
    name: 'SubQ AI (Nova)',
    provider: 'openai_compatible',
    baseUrl: 'https://api.subq.ai/v1',
    suggestedModel: 'subq-savant-1.4',
  },
  {
    id: 'kira_ai',
    name: 'Kira AI',
    provider: 'openai_compatible',
    baseUrl: 'https://kiraai.vn/api/v1',
    suggestedModel: 'subq-savant-1.4',
  },
  {
    id: 'deepseek_official',
    name: 'DeepSeek (official)',
    provider: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    suggestedModel: 'deepseek-chat',
  },
  {
    id: '100milionseek',
    name: '100milionseek (DeepSeek proxy)',
    provider: 'openai_compatible',
    baseUrl: 'https://100milionseek.top/v1',
    suggestedModel: 'deepseek-v4.1-flash-free',
    concurrency: 1,
    maxRetries: 6,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    provider: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    suggestedModel: '',
    extraHeaders: {
      'HTTP-Referer': 'https://p2pchats.ai.studio',
      'X-Title': 'p2p chats',
    },
  },
  {
    id: 'groq',
    name: 'Groq',
    provider: 'openai_compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    suggestedModel: 'llama-3.3-70b-versatile',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    provider: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    suggestedModel: 'gpt-4o-mini',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    provider: 'openai_compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    suggestedModel: 'mistral-large-latest',
  },
  {
    id: 'together_ai',
    name: 'Together AI',
    provider: 'openai_compatible',
    baseUrl: 'https://api.together.xyz/v1',
    suggestedModel: '',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    suggestedModel: 'claude-3-5-haiku-20241022',
  },
  {
    id: 'google_gemini',
    name: 'Google Gemini',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    suggestedModel: 'gemini-2.5-flash',
  },
  {
    id: 'custom_openai',
    name: 'Custom (OpenAI-compatible)',
    provider: 'openai_compatible',
    baseUrl: '',
    suggestedModel: '',
  },
];

const CUSTOM_PREFIX = 'translate_custom_engine_';
const INDEX_KEY = 'translate_custom_engines_index';
const HISTORY_SUFFIX = '_history';
const STATS_SUFFIX = '_stats';
const TOMBSTONE_SUFFIX = '_tombstone';
const MAX_HISTORY = 10;
const MAX_RECENT_ERRORS = 20;

// In-memory cache
const customEngineCache = new Map<string, CustomEngine>();

// --------------------------------------------------------------------------
// Key Encryption & Decryption (AES-256-GCM)
// --------------------------------------------------------------------------

function getEncryptionKey(): Buffer {
  const secret =
    process.env.ENGINE_SECRETS_KEY ||
    `engine-keys:${process.env.SESSION_SECRET || 'internal_p2p_chats_default_secret'}`;
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptApiKey(plainKey: string): { encrypted: string; last4: string } {
  const trimmed = plainKey.trim();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const serialized = `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
  const last4 = trimmed.slice(-4) || '****';
  return { encrypted: serialized, last4 };
}

export function decryptApiKey(encryptedPayload: string): string {
  if (!encryptedPayload.startsWith('v1:')) {
    throw new Error('Unsupported key encryption version');
  }
  const parts = encryptedPayload.split(':');
  if (parts.length !== 4) {
    throw new Error('Invalid encrypted key payload');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const cipherText = Buffer.from(parts[3], 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(cipherText), decipher.final()]);
  return decrypted.toString('utf8');
}

export function maskApiKey(plain: string): string {
  if (!plain) return '';
  if (plain.length <= 8) return '••••';
  return `${plain.slice(0, 4)}…${plain.slice(-4)}`;
}

export function scrubSecretsFromString(text: string, keys: string[]): string {
  let result = text;
  for (const k of keys) {
    if (k && k.length >= 6) {
      result = result.replaceAll(k, maskApiKey(k));
    }
  }
  return result;
}

// --------------------------------------------------------------------------
// URL & SSRF Validation
// --------------------------------------------------------------------------

function isPrivateIp(ip: string): boolean {
  // IPv4 checks
  if (ip === '127.0.0.1' || ip.startsWith('127.')) return true;
  if (ip.startsWith('10.')) return true;
  if (ip.startsWith('192.168.')) return true;
  if (ip.startsWith('169.254.')) return true; // link-local / cloud metadata

  const m172 = ip.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number.parseInt(m172[1], 10);
    if (second >= 16 && second <= 31) return true;
  }

  // IPv6 checks
  if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') return true;
  const ipLower = ip.toLowerCase();
  if (ipLower.startsWith('fc') || ipLower.startsWith('fd') || ipLower.startsWith('fe80:')) return true;

  return false;
}

export async function validateAndNormalizeEngineUrl(
  rawUrl: string,
  provider: CustomProviderType
): Promise<string> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('Base URL is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Base URL format.');
  }

  const isDev = process.env.NODE_ENV !== 'production';
  const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';

  if (parsed.protocol !== 'https:') {
    if (!(isDev && isLocalHost && parsed.protocol === 'http:')) {
      throw new Error('Base URL must use HTTPS.');
    }
  }

  if (parsed.username || parsed.password) {
    throw new Error('Base URL must not contain embedded username or password credentials.');
  }

  // SSRF DNS resolution guard (rechecked on requests as well)
  if (!isLocalHost) {
    try {
      const records = await dns.promises.lookup(parsed.hostname, { all: true });
      for (const rec of records) {
        if (isPrivateIp(rec.address)) {
          throw new Error('Base URL resolves to a prohibited private or link-local network address.');
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('prohibited private')) {
        throw err;
      }
      throw new Error(`Unable to resolve host ${parsed.hostname}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Normalization
  let cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (provider === 'openai_compatible') {
    if (cleanPath.endsWith('/chat/completions') || cleanPath.endsWith('/completions')) {
      parsed.pathname = cleanPath;
      return parsed.toString();
    }
    if (cleanPath === '') {
      parsed.pathname = '/v1/chat/completions';
      return parsed.toString();
    }
    parsed.pathname = `${cleanPath}/chat/completions`;
    return parsed.toString();
  }

  parsed.pathname = cleanPath;
  return parsed.toString();
}

export function deriveModelsEndpointUrl(normalizedOrRawUrl: string, provider: CustomProviderType): string {
  const parsed = new URL(normalizedOrRawUrl.trim());
  const cleanPath = parsed.pathname.replace(/\/+$/, '');

  if (provider === 'openai_compatible') {
    if (cleanPath.endsWith('/chat/completions')) {
      parsed.pathname = `${cleanPath.slice(0, -'/chat/completions'.length)}/models`;
    } else if (cleanPath.endsWith('/completions')) {
      parsed.pathname = `${cleanPath.slice(0, -'/completions'.length)}/models`;
    } else if (cleanPath.endsWith('/models')) {
      parsed.pathname = cleanPath;
    } else if (cleanPath === '') {
      parsed.pathname = '/v1/models';
    } else {
      parsed.pathname = `${cleanPath}/models`;
    }
    parsed.search = '';
    return parsed.toString();
  }

  if (provider === 'anthropic') {
    if (cleanPath.endsWith('/v1/messages')) {
      parsed.pathname = `${cleanPath.slice(0, -'/messages'.length)}/models`;
    } else if (cleanPath.endsWith('/v1')) {
      parsed.pathname = `${cleanPath}/models`;
    } else if (cleanPath.endsWith('/models')) {
      parsed.pathname = cleanPath;
    } else {
      parsed.pathname = `${cleanPath}/v1/models`;
    }
    parsed.search = '';
    return parsed.toString();
  }

  // Gemini
  let gemBase = cleanPath;
  if (!gemBase || gemBase.includes('chat/completions')) {
    return 'https://generativelanguage.googleapis.com/v1beta/models';
  }
  if (gemBase.endsWith('/models')) {
    parsed.pathname = gemBase;
  } else {
    parsed.pathname = `${gemBase}/models`;
  }
  parsed.search = '';
  return parsed.toString();
}

export async function discoverModelsForProvider(params: {
  provider: CustomProviderType;
  baseUrl: string;
  apiKey: string;
  extraHeaders?: Record<string, string>;
}): Promise<string[]> {
  const { provider, apiKey } = params;
  const trimmedKey = (apiKey || '').trim();
  if (!trimmedKey) {
    throw new Error('API key is required to load models.');
  }

  // Validates HTTPS & blocks private/metadata IPs
  const normalizedUrl = await validateAndNormalizeEngineUrl(params.baseUrl, provider);
  const modelsUrl = deriveModelsEndpointUrl(normalizedUrl, provider);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'aistudio-build',
    ...(params.extraHeaders || {}),
  };

  if (provider === 'openai_compatible') {
    headers.Authorization = `Bearer ${trimmedKey}`;
  } else if (provider === 'anthropic') {
    headers['x-api-key'] = trimmedKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (provider === 'gemini') {
    headers['x-goog-api-key'] = trimmedKey;
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15_000);
  let resp: Response;
  try {
    resp = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: abort.signal,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to connect to ${modelsUrl}: ${scrubSecretsFromString(rawMsg, [trimmedKey])}`);
  } finally {
    clearTimeout(timer);
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const scrubbed = scrubSecretsFromString(errText.slice(0, 260), [trimmedKey]);
    throw new Error(`Provider returned HTTP ${resp.status}${scrubbed ? `: ${scrubbed}` : ''}`);
  }

  const raw = (await resp.json()) as
    | { data?: Array<{ id?: unknown; name?: unknown } | string>; models?: Array<{ id?: unknown; name?: unknown } | string> }
    | Array<{ id?: unknown; name?: unknown } | string>;

  const listRaw = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.data)
      ? raw.data
      : Array.isArray(raw?.models)
        ? raw.models
        : [];

  const models = Array.from(
    new Set(
      listRaw
        .map((m) => {
          let id = '';
          if (typeof m === 'string') {
            id = m.trim();
          } else if (m && typeof m === 'object') {
            const obj = m as { id?: unknown; name?: unknown };
            if (typeof obj.id === 'string') id = obj.id.trim();
            else if (typeof obj.name === 'string') id = obj.name.trim();
          }
          if (provider === 'gemini' && id.startsWith('models/')) {
            id = id.slice('models/'.length);
          }
          return id;
        })
        .filter((id) => Boolean(id) && !/(?:whisper|tts|stt|embedding|embed|dall-e|imagen)/i.test(id))
    )
  );

  return models;
}

// --------------------------------------------------------------------------
// Storage & CRUD Operations
// --------------------------------------------------------------------------

export function getCustomEnginesIndex(): string[] {
  try {
    const row = db
      .prepare('SELECT value FROM platform_settings WHERE key = ?')
      .get(INDEX_KEY) as { value?: string } | undefined;
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCustomEnginesIndex(ids: string[]): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(INDEX_KEY, JSON.stringify(ids), nowIso);
  persistPlatformSettingKeyToCloudBg(INDEX_KEY);
}

export function listCustomEngines(): CustomEngine[] {
  const index = getCustomEnginesIndex();
  const engines: CustomEngine[] = [];
  for (const id of index) {
    const eng = getCustomEngine(id);
    if (eng) engines.push(eng);
  }
  return engines;
}

export function getCustomEngine(id: string): CustomEngine | null {
  if (!id || !id.startsWith('custom_')) return null;
  const cached = customEngineCache.get(id);
  if (cached) return cached;

  try {
    const row = db
      .prepare('SELECT value FROM platform_settings WHERE key = ?')
      .get(`${CUSTOM_PREFIX}${id}`) as { value?: string } | undefined;
    if (!row?.value) return null;
    const eng = JSON.parse(row.value) as CustomEngine;
    customEngineCache.set(id, eng);
    return eng;
  } catch {
    return null;
  }
}

export function getEngineTombstoneName(id: string): string | null {
  try {
    const row = db
      .prepare('SELECT value FROM platform_settings WHERE key = ?')
      .get(`${CUSTOM_PREFIX}${id}${TOMBSTONE_SUFFIX}`) as { value?: string } | undefined;
    return row?.value || null;
  } catch {
    return null;
  }
}

export function getCustomEngineHistory(id: string): Array<Partial<CustomEngine>> {
  try {
    const row = db
      .prepare('SELECT value FROM platform_settings WHERE key = ?')
      .get(`${CUSTOM_PREFIX}${id}${HISTORY_SUFFIX}`) as { value?: string } | undefined;
    if (!row?.value) return [];
    const list = JSON.parse(row.value);
    return Array.isArray(list) ? list.slice(0, MAX_HISTORY) : [];
  } catch {
    return [];
  }
}

function pushCustomEngineHistory(engine: CustomEngine): void {
  // Omit keys from history
  const clone = { ...engine };
  delete (clone as Record<string, unknown>).keys;

  const history = getCustomEngineHistory(engine.id);
  const updatedHistory = [clone, ...history].slice(0, MAX_HISTORY);

  const historyKey = `${CUSTOM_PREFIX}${engine.id}${HISTORY_SUFFIX}`;
  const nowIso = new Date().toISOString();
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(historyKey, JSON.stringify(updatedHistory), nowIso);
  persistPlatformSettingKeyToCloudBg(historyKey);
}

export function restoreCustomEngineVersion(
  engineId: string,
  index: number,
  adminId: string | null = null
): CustomEngine {
  const current = getCustomEngine(engineId);
  if (!current) throw new Error('Custom translation engine not found.');
  const history = getCustomEngineHistory(engineId);
  if (index < 0 || index >= history.length) {
    throw new Error('Invalid history version index.');
  }
  const snapshot = history[index];
  pushCustomEngineHistory(current);

  const restored: CustomEngine = {
    ...current,
    ...snapshot,
    id: current.id,
    keys: current.keys,
    createdAt: current.createdAt,
    updatedAt: new Date().toISOString(),
    updatedBy: adminId,
  };
  persistCustomEngine(restored);
  return restored;
}

function persistCustomEngine(engine: CustomEngine): void {
  const nowIso = new Date().toISOString();
  const cfgKey = `${CUSTOM_PREFIX}${engine.id}`;
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(cfgKey, JSON.stringify(engine), nowIso);

  customEngineCache.set(engine.id, engine);
  persistPlatformSettingKeyToCloudBg(cfgKey);
}

const SLUG_RE = /^[a-z0-9_]{3,24}$/;
const MODEL_NAME_RE = /^[A-Za-z0-9._:/@-]*$/;

export function slugifyEngineName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const candidate = cleaned.slice(0, 24);
  return candidate.length >= 3 ? candidate : `eng_${Date.now().toString(36)}`;
}

export async function createCustomEngine(
  input: {
    adminName: string;
    publicName: string;
    description?: string;
    provider: CustomProviderType;
    baseUrl: string;
    model: string;
    fallbackModels?: string[];
    stream?: boolean;
    jsonMode?: boolean;
    temperature?: number | null;
    maxTokens?: number | null;
    reasoningEffort?: 'low' | 'medium' | 'high' | null;
    stripThinking?: boolean;
    extraHeaders?: Record<string, string>;
    extraBody?: Record<string, unknown>;
    concurrency?: number;
    batchParagraphs?: number;
    batchMaxChars?: number;
    connectTimeoutMs?: number;
    totalTimeoutMs?: number;
    maxRetries?: number;
    requestsPerMinute?: number | null;
    dailyRequestCap?: number | null;
    translationPrompt?: string;
    glossaryPrompt?: string;
    keys?: Array<{ label: string; value: string }>;
  },
  adminId: string | null = null
): Promise<CustomEngine> {
  const adminName = (input.adminName || '').trim();
  if (!adminName) throw new Error('Admin name is required.');

  const publicName = (input.publicName || '').trim();
  if (!publicName || publicName.length > 40) {
    throw new Error('Public name must be between 1 and 40 characters.');
  }

  // Check unique publicName across custom engines
  const allEngines = listCustomEngines();
  if (allEngines.some((e) => e.publicName.toLowerCase() === publicName.toLowerCase())) {
    throw new Error(`An engine with public name "${publicName}" already exists.`);
  }

  // Generate immutable slug
  let slug = slugifyEngineName(adminName);
  let id = `custom_${slug}`;
  if (getCustomEngine(id) || allEngines.some((e) => e.id === id)) {
    id = `custom_${slug}_${Math.floor(100 + Math.random() * 900)}`;
  }

  const model = (input.model || '').trim();
  if (model.length > 120 || (model && !MODEL_NAME_RE.test(model))) {
    throw new Error('Model name is invalid.');
  }

  const normalizedUrl = await validateAndNormalizeEngineUrl(input.baseUrl, input.provider);

  const keys: CustomEngineKey[] = [];
  if (Array.isArray(input.keys)) {
    for (const k of input.keys) {
      if (!k.value?.trim()) continue;
      const { encrypted, last4 } = encryptApiKey(k.value);
      keys.push({
        id: `key_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        label: (k.label || 'Primary Key').trim(),
        encrypted,
        last4,
        enabled: true,
        addedAt: new Date().toISOString(),
        lastUsedAt: null,
        lastError: null,
        disabledUntil: null,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const engine: CustomEngine = {
    id,
    adminName,
    publicName,
    description: (input.description || '').slice(0, 500),
    status: 'draft',
    provider: input.provider,
    baseUrl: normalizedUrl,
    keys,
    keyStrategy: 'failover',
    model,
    fallbackModels: Array.isArray(input.fallbackModels)
      ? input.fallbackModels.map((m) => String(m).trim()).filter(Boolean).slice(0, 6)
      : [],
    stream: input.stream !== false,
    jsonMode: Boolean(input.jsonMode),
    temperature: typeof input.temperature === 'number' ? input.temperature : 0.3,
    maxTokens: typeof input.maxTokens === 'number' ? input.maxTokens : null,
    reasoningEffort: input.reasoningEffort || null,
    stripThinking: input.stripThinking !== false,
    extraHeaders: input.extraHeaders || {},
    extraBody: input.extraBody || {},
    concurrency: Math.min(8, Math.max(1, input.concurrency || 2)),
    batchParagraphs: Math.min(5, Math.max(1, input.batchParagraphs || 3)),
    batchMaxChars: Math.min(4000, Math.max(500, input.batchMaxChars || 2000)),
    connectTimeoutMs: input.connectTimeoutMs || 30_000,
    totalTimeoutMs: input.totalTimeoutMs || 300_000,
    maxRetries: Math.min(6, Math.max(1, input.maxRetries || 3)),
    requestsPerMinute: input.requestsPerMinute || null,
    dailyRequestCap: input.dailyRequestCap || null,
    translationPrompt: input.translationPrompt || '',
    glossaryPrompt: input.glossaryPrompt || '',
    createdAt: nowIso,
    updatedAt: nowIso,
    updatedBy: adminId,
  };

  persistCustomEngine(engine);
  const index = getCustomEnginesIndex();
  saveCustomEnginesIndex([...index, engine.id]);

  return engine;
}

export async function updateCustomEngine(
  id: string,
  partial: Partial<CustomEngine>,
  adminId: string | null = null
): Promise<CustomEngine> {
  const current = getCustomEngine(id);
  if (!current) throw new Error('Custom translation engine not found.');

  pushCustomEngineHistory(current);

  const updated = { ...current };

  if (partial.adminName !== undefined) {
    const val = partial.adminName.trim();
    if (!val) throw new Error('Admin name cannot be empty.');
    updated.adminName = val;
  }

  if (partial.publicName !== undefined) {
    const val = partial.publicName.trim();
    if (!val || val.length > 40) throw new Error('Public name must be between 1 and 40 characters.');
    const all = listCustomEngines().filter((e) => e.id !== id);
    if (all.some((e) => e.publicName.toLowerCase() === val.toLowerCase())) {
      throw new Error(`An engine with public name "${val}" already exists.`);
    }
    updated.publicName = val;
  }

  if (partial.description !== undefined) {
    updated.description = (partial.description || '').slice(0, 500);
  }

  if (partial.baseUrl !== undefined) {
    updated.baseUrl = await validateAndNormalizeEngineUrl(partial.baseUrl, partial.provider || current.provider);
  }

  if (partial.model !== undefined) {
    const m = partial.model.trim();
    if (m.length > 120 || (m && !MODEL_NAME_RE.test(m))) {
      throw new Error('Model name is invalid.');
    }
    updated.model = m;
  }

  if (partial.fallbackModels !== undefined) {
    updated.fallbackModels = (partial.fallbackModels || [])
      .map((m) => m.trim())
      .filter(Boolean)
      .slice(0, 6);
  }

  if (partial.stream !== undefined) updated.stream = Boolean(partial.stream);
  if (partial.jsonMode !== undefined) updated.jsonMode = Boolean(partial.jsonMode);
  if (partial.stripThinking !== undefined) updated.stripThinking = Boolean(partial.stripThinking);

  if (partial.temperature !== undefined) {
    if (partial.temperature !== null && (partial.temperature < 0 || partial.temperature > 1.5)) {
      throw new Error('Temperature must be between 0 and 1.5.');
    }
    updated.temperature = partial.temperature;
  }

  if (partial.maxTokens !== undefined) updated.maxTokens = partial.maxTokens;
  if (partial.reasoningEffort !== undefined) updated.reasoningEffort = partial.reasoningEffort;
  if (partial.extraHeaders !== undefined) {
    const scrubbed: Record<string, string> = {};
    for (const [k, v] of Object.entries(partial.extraHeaders || {})) {
      if (k.toLowerCase() === 'authorization') continue; // Do not allow overriding authorization
      scrubbed[k] = String(v);
    }
    updated.extraHeaders = scrubbed;
  }

  if (partial.extraBody !== undefined) {
    const scrubbed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(partial.extraBody || {})) {
      if (['model', 'messages', 'stream', 'response_format'].includes(k.toLowerCase())) continue;
      scrubbed[k] = v;
    }
    updated.extraBody = scrubbed;
  }

  if (partial.concurrency !== undefined) {
    updated.concurrency = Math.min(8, Math.max(1, partial.concurrency));
  }
  if (partial.batchParagraphs !== undefined) {
    updated.batchParagraphs = Math.min(5, Math.max(1, partial.batchParagraphs));
  }
  if (partial.batchMaxChars !== undefined) {
    updated.batchMaxChars = Math.min(4000, Math.max(500, partial.batchMaxChars));
  }
  if (partial.connectTimeoutMs !== undefined) updated.connectTimeoutMs = partial.connectTimeoutMs;
  if (partial.totalTimeoutMs !== undefined) updated.totalTimeoutMs = partial.totalTimeoutMs;
  if (partial.maxRetries !== undefined) {
    updated.maxRetries = Math.min(6, Math.max(1, partial.maxRetries));
  }
  if (partial.requestsPerMinute !== undefined) updated.requestsPerMinute = partial.requestsPerMinute;
  if (partial.dailyRequestCap !== undefined) updated.dailyRequestCap = partial.dailyRequestCap;
  if (partial.keyStrategy !== undefined) updated.keyStrategy = partial.keyStrategy;

  if (partial.translationPrompt !== undefined) {
    if (partial.translationPrompt && partial.translationPrompt.length > 12000) {
      throw new Error('Translation prompt cannot exceed 12,000 characters.');
    }
    updated.translationPrompt = partial.translationPrompt;
  }

  if (partial.glossaryPrompt !== undefined) {
    if (partial.glossaryPrompt && partial.glossaryPrompt.length > 12000) {
      throw new Error('Glossary prompt cannot exceed 12,000 characters.');
    }
    updated.glossaryPrompt = partial.glossaryPrompt;
  }

  if (partial.lastTestAt !== undefined) updated.lastTestAt = partial.lastTestAt;
  if (partial.lastTestOk !== undefined) updated.lastTestOk = partial.lastTestOk;

  updated.updatedAt = new Date().toISOString();
  updated.updatedBy = adminId;

  persistCustomEngine(updated);
  return updated;
}

export function addCustomEngineKey(
  engineId: string,
  label: string,
  plainValue: string,
  adminId: string | null = null
): CustomEngine {
  const engine = getCustomEngine(engineId);
  if (!engine) throw new Error('Custom translation engine not found.');
  if (!plainValue?.trim()) throw new Error('API key value is required.');

  const { encrypted, last4 } = encryptApiKey(plainValue);
  const newKey: CustomEngineKey = {
    id: `key_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    label: (label || `Key ${engine.keys.length + 1}`).trim(),
    encrypted,
    last4,
    enabled: true,
    addedAt: new Date().toISOString(),
    lastUsedAt: null,
    lastError: null,
    disabledUntil: null,
  };

  engine.keys.push(newKey);
  engine.updatedAt = new Date().toISOString();
  engine.updatedBy = adminId;

  persistCustomEngine(engine);
  return engine;
}

export function updateCustomEngineKey(
  engineId: string,
  keyId: string,
  updates: { label?: string; enabled?: boolean; clearDisabledUntil?: boolean },
  adminId: string | null = null
): CustomEngine {
  const engine = getCustomEngine(engineId);
  if (!engine) throw new Error('Custom translation engine not found.');

  const key = engine.keys.find((k) => k.id === keyId);
  if (!key) throw new Error('API key not found.');

  if (updates.label !== undefined) key.label = updates.label.trim();
  if (updates.enabled !== undefined) key.enabled = Boolean(updates.enabled);
  if (updates.clearDisabledUntil) {
    key.disabledUntil = null;
    key.lastError = null;
  }

  engine.updatedAt = new Date().toISOString();
  engine.updatedBy = adminId;
  persistCustomEngine(engine);
  return engine;
}

export function clearCustomEngineKeyCooldowns(
  engineId: string,
  onlyKeyId?: string
): void {
  const engine = getCustomEngine(engineId);
  if (!engine) return;
  let changed = false;
  for (const key of engine.keys) {
    if (onlyKeyId && key.id !== onlyKeyId) continue;
    if (key.disabledUntil !== null || key.lastError !== null) {
      key.disabledUntil = null;
      key.lastError = null;
      changed = true;
    }
  }
  if (changed) {
    engine.updatedAt = new Date().toISOString();
    persistCustomEngine(engine);
  }
}

export function deleteCustomEngineKey(
  engineId: string,
  keyId: string,
  adminId: string | null = null
): CustomEngine {
  const engine = getCustomEngine(engineId);
  if (!engine) throw new Error('Custom translation engine not found.');

  if (engine.status === 'live') {
    const remainingEnabled = engine.keys.filter((k) => k.id !== keyId && k.enabled);
    if (remainingEnabled.length === 0) {
      throw new Error('Cannot delete the last enabled API key of a live engine. Disable the engine first.');
    }
  }

  engine.keys = engine.keys.filter((k) => k.id !== keyId);
  engine.updatedAt = new Date().toISOString();
  engine.updatedBy = adminId;
  persistCustomEngine(engine);
  return engine;
}

export function setCustomEngineStatus(
  engineId: string,
  status: 'draft' | 'live' | 'disabled',
  force = false,
  adminId: string | null = null
): CustomEngine {
  const engine = getCustomEngine(engineId);
  if (!engine) throw new Error('Custom translation engine not found.');

  if (status === 'live') {
    if (!engine.model || !engine.model.trim() || engine.model.trim() === 'default-model') {
      throw new Error('A Model ID must be selected before publishing live.');
    }
    const hasEnabledKey = engine.keys.some((k) => k.enabled);
    if (!hasEnabledKey) {
      throw new Error('At least one enabled API key is required before publishing live.');
    }
  }

  engine.status = status;
  engine.updatedAt = new Date().toISOString();
  engine.updatedBy = adminId;
  persistCustomEngine(engine);
  return engine;
}

export function deleteCustomEngine(engineId: string, _adminId: string | null = null): void {
  const engine = getCustomEngine(engineId);
  if (!engine) throw new Error('Custom translation engine not found.');

  // Check for active or paused jobs
  const jobCounts = db
    .prepare(
      "SELECT COUNT(*) as count FROM translate_jobs WHERE engine_tier = ? AND status IN ('running', 'paused', 'parsed')"
    )
    .get(engineId) as { count?: number } | undefined;
  if ((jobCounts?.count || 0) > 0) {
    const count = jobCounts?.count || 0;
    throw new Error(
      `Cannot delete engine with ${count} active or paused job(s). Please disable the engine instead.`
    );
  }

  // Check for live unredeemed codes
  const codeCounts = db
    .prepare(
      "SELECT COUNT(*) as count FROM translate_access_codes WHERE tier = ? AND status = 'live' AND redeemed_at IS NULL"
    )
    .get(engineId) as { count?: number } | undefined;
  if ((codeCounts?.count || 0) > 0) {
    const count = codeCounts?.count || 0;
    throw new Error(
      `Cannot delete engine with ${count} unredeemed live access code(s). Please revoke them or disable the engine.`
    );
  }

  // Save tombstone publicName for historical display on completed jobs
  const tombstoneKey = `${CUSTOM_PREFIX}${engineId}${TOMBSTONE_SUFFIX}`;
  const nowIso = new Date().toISOString();
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(tombstoneKey, engine.publicName, nowIso);
  persistPlatformSettingKeyToCloudBg(tombstoneKey);

  // Remove from index
  const index = getCustomEnginesIndex().filter((id) => id !== engineId);
  saveCustomEnginesIndex(index);

  // Delete main row
  const cfgKey = `${CUSTOM_PREFIX}${engineId}`;
  db.prepare('DELETE FROM platform_settings WHERE key = ?').run(cfgKey);
  customEngineCache.delete(engineId);
}

export function duplicateCustomEngine(engineId: string, adminId: string | null = null): CustomEngine {
  const source = getCustomEngine(engineId);
  if (!source) throw new Error('Source engine not found.');

  const baseAdminName = `${source.adminName} (Copy)`;
  const basePublicName = `${source.publicName} Copy`.slice(0, 40);

  let slug = slugifyEngineName(baseAdminName);
  let id = `custom_${slug}`;
  if (getCustomEngine(id)) {
    id = `custom_${slug}_${Math.floor(100 + Math.random() * 900)}`;
  }

  const nowIso = new Date().toISOString();
  const copy: CustomEngine = {
    ...source,
    id,
    adminName: baseAdminName,
    publicName: basePublicName,
    status: 'draft',
    keys: [], // Keys are NOT copied
    createdAt: nowIso,
    updatedAt: nowIso,
    updatedBy: adminId,
  };

  persistCustomEngine(copy);
  const index = getCustomEnginesIndex();
  saveCustomEnginesIndex([...index, id]);

  return copy;
}

// --------------------------------------------------------------------------
// Usage & Stats Tracking
// --------------------------------------------------------------------------

function getKarachiDateString(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function getCustomEngineStats(id: string): CustomEngineStats {
  const defaultStats: CustomEngineStats = {
    requestsToday: 0,
    requestsTotal: 0,
    failuresByClass: {},
    averageLatencyMs: 0,
    totalLatencySumMs: 0,
    promptTokens: 0,
    completionTokens: 0,
    recentErrors: [],
    lastResetAt: new Date().toISOString(),
    lastDayResetDate: getKarachiDateString(),
  };

  try {
    const row = db
      .prepare('SELECT value FROM platform_settings WHERE key = ?')
      .get(`${CUSTOM_PREFIX}${id}${STATS_SUFFIX}`) as { value?: string } | undefined;
    if (!row?.value) return defaultStats;
    const stats = JSON.parse(row.value) as CustomEngineStats;

    // Check if daily reset is needed (00:00 Asia/Karachi)
    const todayKarachi = getKarachiDateString();
    if (stats.lastDayResetDate !== todayKarachi) {
      stats.requestsToday = 0;
      stats.lastDayResetDate = todayKarachi;
    }
    return stats;
  } catch {
    return defaultStats;
  }
}

let lastStatsFlushAt = 0;

export function recordCustomEngineUsage(
  id: string,
  metrics: {
    success: boolean;
    latencyMs: number;
    promptTokens?: number;
    completionTokens?: number;
    errorClass?: string;
    httpStatus?: number | null;
    errorMessage?: string;
  }
): void {
  const stats = getCustomEngineStats(id);
  stats.requestsToday += 1;
  stats.requestsTotal += 1;
  stats.totalLatencySumMs += metrics.latencyMs;
  stats.averageLatencyMs = Math.round(stats.totalLatencySumMs / stats.requestsTotal);

  if (metrics.promptTokens) stats.promptTokens += metrics.promptTokens;
  if (metrics.completionTokens) stats.completionTokens += metrics.completionTokens;

  if (!metrics.success && metrics.errorClass) {
    stats.failuresByClass[metrics.errorClass] = (stats.failuresByClass[metrics.errorClass] || 0) + 1;

    const scrubbedMsg = (metrics.errorMessage || 'Unknown error').slice(0, 300);
    stats.recentErrors.unshift({
      time: new Date().toISOString(),
      errorClass: metrics.errorClass,
      status: metrics.httpStatus || null,
      message: scrubbedMsg,
    });
    stats.recentErrors = stats.recentErrors.slice(0, MAX_RECENT_ERRORS);
  }

  // Periodic flush
  const now = Date.now();
  if (now - lastStatsFlushAt > 15_000 || !metrics.success) {
    lastStatsFlushAt = now;
    const nowIso = new Date().toISOString();
    const statsKey = `${CUSTOM_PREFIX}${id}${STATS_SUFFIX}`;
    db.prepare(
      'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    ).run(statsKey, JSON.stringify(stats), nowIso);
    persistPlatformSettingKeyToCloudBg(statsKey);
  }
}

export function resetCustomEngineStats(id: string): void {
  const stats: CustomEngineStats = {
    requestsToday: 0,
    requestsTotal: 0,
    failuresByClass: {},
    averageLatencyMs: 0,
    totalLatencySumMs: 0,
    promptTokens: 0,
    completionTokens: 0,
    recentErrors: [],
    lastResetAt: new Date().toISOString(),
    lastDayResetDate: getKarachiDateString(),
  };

  const nowIso = new Date().toISOString();
  const statsKey = `${CUSTOM_PREFIX}${id}${STATS_SUFFIX}`;
  db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(statsKey, JSON.stringify(stats), nowIso);
  persistPlatformSettingKeyToCloudBg(statsKey);
}
