import {
  type CustomEngine,
  type CustomEngineKey,
  decryptApiKey,
  maskApiKey,
  scrubSecretsFromString,
  recordCustomEngineUsage,
  updateCustomEngineKey,
  clearCustomEngineKeyCooldowns,
  getCustomEngine,
} from './customEngines.ts';

export class CustomEngineFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomEngineFatalError';
  }
}

// In-memory unsupported param cache (e.g. models that reject temperature or response_format)
// Key: `${engineId}:${paramName}` -> expiresAt
const unsupportedParamsCache = new Map<string, number>();

// In-memory blocked models (e.g. models returning model_not_allowed)
// Key: `${engineId}:${modelName}` -> unblockAt
const blockedModelsCache = new Map<string, number>();

// Adaptive concurrency penalty
// Key: engineId -> { penalty: number, until: number }
const adaptiveConcurrencyCache = new Map<string, { penalty: number; until: number }>();

// Engine-level active concurrency counter
const activeEngineRequests = new Map<string, number>();

// Engine-level RPM rate limiting
// Key: engineId -> timestamp[]
const rpmTimestamps = new Map<string, number[]>();

export function clearEngineTransientCaches(engineId: string): void {
  const prefix = `${engineId}:`;
  for (const k of Array.from(blockedModelsCache.keys())) {
    if (k.startsWith(prefix)) blockedModelsCache.delete(k);
  }
  for (const k of Array.from(unsupportedParamsCache.keys())) {
    if (k.startsWith(prefix)) unsupportedParamsCache.delete(k);
  }
  adaptiveConcurrencyCache.delete(engineId);
  rpmTimestamps.delete(engineId);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function stripThinkingTags(text: string): string {
  let cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // Also strip unclosed opening tag if stream ended inside thinking
  cleaned = cleaned.replace(/<think>[\s\S]*$/gi, '');
  return cleaned.trim();
}

/**
 * Checks and respects the engine's requestsPerMinute limit.
 */
async function throttleRpm(engine: CustomEngine): Promise<void> {
  if (!engine.requestsPerMinute || engine.requestsPerMinute <= 0) return;

  const now = Date.now();
  let timestamps = rpmTimestamps.get(engine.id) || [];
  timestamps = timestamps.filter((t) => now - t < 60_000);

  if (timestamps.length >= engine.requestsPerMinute) {
    const oldest = timestamps[0];
    const waitTime = Math.max(100, 60_000 - (now - oldest) + 50);
    await sleepMs(waitTime);
    return throttleRpm(engine);
  }

  timestamps.push(Date.now());
  rpmTimestamps.set(engine.id, timestamps);
}

/**
 * Manages engine concurrency semaphore.
 */
async function acquireEngineConcurrency(engine: CustomEngine): Promise<() => void> {
  const penaltyInfo = adaptiveConcurrencyCache.get(engine.id);
  const penalty = penaltyInfo && penaltyInfo.until > Date.now() ? penaltyInfo.penalty : 0;
  const effectiveMax = Math.max(1, engine.concurrency - penalty);

  while (true) {
    const active = activeEngineRequests.get(engine.id) || 0;
    if (active < effectiveMax) {
      activeEngineRequests.set(engine.id, active + 1);
      return () => {
        const cur = activeEngineRequests.get(engine.id) || 1;
        activeEngineRequests.set(engine.id, Math.max(0, cur - 1));
      };
    }
    await sleepMs(100);
  }
}

/**
 * Picks an available key according to strategy.
 */
function pickKey(
  engine: CustomEngine,
  attemptIndex: number
): { key: CustomEngineKey; plainKey: string } | null {
  const now = Date.now();
  const available = engine.keys.filter((k) => k.enabled && (!k.disabledUntil || k.disabledUntil <= now));
  if (available.length === 0) return null;

  let selected: CustomEngineKey;
  if (engine.keyStrategy === 'round_robin') {
    selected = available[attemptIndex % available.length];
  } else {
    // Failover: first available key
    selected = available[0];
  }

  try {
    const plain = decryptApiKey(selected.encrypted);
    return { key: selected, plainKey: plain };
  } catch {
    return null;
  }
}

/**
 * Disables a key temporarily on 401/403.
 */
function handleAuthFailure(engineId: string, keyId: string, errorMsg: string): void {
  const now = Date.now();
  const disabledUntil = now + 30 * 60 * 1000; // 30 minutes
  try {
    updateCustomEngineKey(engineId, keyId, {
      enabled: true, // keep enabled flag but set disabledUntil
    });
    const eng = getCustomEngine(engineId);
    if (eng) {
      const k = eng.keys.find((x) => x.id === keyId);
      if (k) {
        k.disabledUntil = disabledUntil;
        k.lastError = errorMsg.slice(0, 150);
      }
    }
  } catch (err) {
    console.warn('[customEngine] Failed to mark key auth failure:', err);
  }
}

export async function callCustomEngineOnce(params: {
  engine: CustomEngine;
  modelOverride?: string;
  systemPrompt: string;
  userPrompt: string;
  controller?: { paused: boolean; cancelled: boolean };
  keyOverride?: string;
}): Promise<{
  content: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
  keyId: string;
  latencyMs: number;
  modelUsed: string;
}> {
  const { engine } = params;

  if (params.controller?.cancelled) throw new Error('JOB_CANCELLED');
  if (params.controller?.paused) throw new Error('JOB_PAUSED');

  // Check daily request cap
  if (engine.dailyRequestCap && engine.dailyRequestCap > 0) {
    const stats = (await import('./customEngines.ts')).getCustomEngineStats(engine.id);
    if (stats.requestsToday >= engine.dailyRequestCap) {
      throw new CustomEngineFatalError(
        `Engine "${engine.publicName}" reached its daily request cap (${engine.dailyRequestCap}). Translation paused.`
      );
    }
  }

  // Determine candidate models
  const candidateModels: string[] = [];
  if (params.modelOverride) {
    candidateModels.push(params.modelOverride);
  } else {
    const now = Date.now();
    const primaryBlocked = blockedModelsCache.get(`${engine.id}:${engine.model}`) || 0;
    if (primaryBlocked <= now) {
      candidateModels.push(engine.model);
    }
    for (const fb of engine.fallbackModels) {
      const fbBlocked = blockedModelsCache.get(`${engine.id}:${fb}`) || 0;
      if (fbBlocked <= now && !candidateModels.includes(fb)) {
        candidateModels.push(fb);
      }
    }
    if (candidateModels.length === 0) {
      // If all are marked blocked, retry primary anyway
      candidateModels.push(engine.model);
    }
  }

  const releaseConcurrency = await acquireEngineConcurrency(engine);
  const startTime = Date.now();

  try {
    let lastError: unknown = null;
    let attemptCount = 0;
    const maxRetries = engine.maxRetries || 3;

    for (const modelToTry of candidateModels) {
      for (let retry = 0; retry < maxRetries; retry += 1) {
        if (params.controller?.cancelled) throw new Error('JOB_CANCELLED');
        if (params.controller?.paused) throw new Error('JOB_PAUSED');

        await throttleRpm(engine);

        // Pick key
        let activeKeyId = 'direct';
        let plainKey = params.keyOverride || '';

        if (!plainKey) {
          const picked = pickKey(engine, attemptCount);
          if (!picked) {
            throw new CustomEngineFatalError(
              `"${engine.publicName}" has no authorized or active API keys available.`
            );
          }
          activeKeyId = picked.key.id;
          plainKey = picked.plainKey;
        }

        attemptCount += 1;

        try {
          const result = await executeSingleCustomRequest({
            engine,
            model: modelToTry,
            systemPrompt: params.systemPrompt,
            userPrompt: params.userPrompt,
            apiKey: plainKey,
            controller: params.controller,
          });

          const latencyMs = Date.now() - startTime;
          if (!params.keyOverride && activeKeyId !== 'direct') {
            clearCustomEngineKeyCooldowns(engine.id, activeKeyId);
          }
          recordCustomEngineUsage(engine.id, {
            success: true,
            latencyMs,
            promptTokens: result.usage?.prompt_tokens,
            completionTokens: result.usage?.completion_tokens,
          });

          return {
            content: result.content,
            usage: result.usage,
            keyId: activeKeyId,
            latencyMs,
            modelUsed: modelToTry,
          };
        } catch (err: unknown) {
          lastError = err;
          const status = (err as { status?: number })?.status;
          const msg = err instanceof Error ? err.message : String(err || '');
          const scrubbed = scrubSecretsFromString(msg, [plainKey]);

          // 1. Auth errors
          if (status === 401 || (status === 403 && /unauthorized|invalid.?key|api_key|auth|forbidden/i.test(msg))) {
            if (!params.keyOverride) {
              handleAuthFailure(engine.id, activeKeyId, scrubbed);
            }
            recordCustomEngineUsage(engine.id, {
              success: false,
              latencyMs: Date.now() - startTime,
              errorClass: 'auth',
              httpStatus: status,
              errorMessage: scrubbed,
            });
            // Try next key immediately
            continue;
          }

          // 2. Model errors
          if (
            status === 404 ||
            (status === 403 && /model_not_allowed|model_not_found|does not exist|not found|no endpoints/i.test(msg)) ||
            /model_not_allowed|model_not_found|model does not exist/i.test(msg)
          ) {
            blockedModelsCache.set(`${engine.id}:${modelToTry}`, Date.now() + 10 * 60 * 1000);
            recordCustomEngineUsage(engine.id, {
              success: false,
              latencyMs: Date.now() - startTime,
              errorClass: 'model_not_allowed',
              httpStatus: status,
              errorMessage: scrubbed,
            });
            break; // Break retry loop to move to next candidate model
          }

          // 3. Rate limits or temporary server errors
          const isRateLimit = status === 429 || /rate limit|quota|too many requests/i.test(msg);
          const isTransient =
            isRateLimit ||
            (status && status >= 500) ||
            /econnreset|etimedout|enotfound|fetch failed|stream terminated|timeout|busy|overloaded/i.test(msg);

          if (isTransient) {
            if (isRateLimit) {
              // Adaptive concurrency reduction for 5 minutes
              adaptiveConcurrencyCache.set(engine.id, { penalty: 1, until: Date.now() + 5 * 60 * 1000 });
            }
            const backoffs = [2000, 6000, 15000, 30000];
            const baseWait = backoffs[Math.min(retry, backoffs.length - 1)];
            const jitter = Math.floor(Math.random() * 1000);
            const waitMs = Math.min(60000, baseWait + jitter);

            await sleepMs(waitMs);
            continue;
          }

          // Non-retryable error
          recordCustomEngineUsage(engine.id, {
            success: false,
            latencyMs: Date.now() - startTime,
            errorClass: 'provider_error',
            httpStatus: status,
            errorMessage: scrubbed,
          });
          throw new Error(`[${engine.publicName}] ${scrubbed}`);
        }
      }
    }

    const finalMsg = lastError instanceof Error ? lastError.message : String(lastError || 'Unknown provider error');
    throw new Error(`[${engine.publicName}] Request failed: ${finalMsg}`);
  } finally {
    releaseConcurrency();
  }
}

async function executeSingleCustomRequest(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{
  content: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
}> {
  const { engine, model, systemPrompt, userPrompt, apiKey, controller } = params;

  if (engine.provider === 'openai_compatible') {
    return callOpenAiCompatible({ engine, model, systemPrompt, userPrompt, apiKey, controller });
  }

  if (engine.provider === 'anthropic') {
    return callAnthropic({ engine, model, systemPrompt, userPrompt, apiKey, controller });
  }

  if (engine.provider === 'gemini') {
    return callGeminiCustom({ engine, model, systemPrompt, userPrompt, apiKey, controller });
  }

  throw new Error(`Unsupported provider: ${engine.provider}`);
}

// --------------------------------------------------------------------------
// OpenAI-Compatible Provider Adapter
// --------------------------------------------------------------------------

async function callOpenAiCompatible(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let url = engine.baseUrl.trim();
  try {
    const parsedUrl = new URL(url);
    const cleanPath = parsedUrl.pathname.replace(/\/+$/, '');
    if (!cleanPath.endsWith('/chat/completions') && !cleanPath.endsWith('/completions')) {
      parsedUrl.pathname = cleanPath === '' ? '/v1/chat/completions' : `${cleanPath}/chat/completions`;
      url = parsedUrl.toString();
    }
  } catch {
    // keep url as-is; fetch will surface validation error
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'aistudio-build',
    Authorization: `Bearer ${apiKey}`,
    ...engine.extraHeaders,
  };

  const body: Record<string, unknown> = {
    model,
    stream: engine.stream,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    ...engine.extraBody,
  };

  // Check temperature
  const tempKey = `${engine.id}:temperature`;
  if (engine.temperature !== null && (unsupportedParamsCache.get(tempKey) || 0) <= Date.now()) {
    body.temperature = engine.temperature;
  }

  // Check max_tokens
  if (engine.maxTokens !== null) {
    body.max_tokens = engine.maxTokens;
  }

  // Check reasoning_effort
  const reasoningKey = `${engine.id}:reasoning_effort`;
  if (engine.reasoningEffort && (unsupportedParamsCache.get(reasoningKey) || 0) <= Date.now()) {
    body.reasoning_effort = engine.reasoningEffort;
  }

  // Check jsonMode
  const jsonKey = `${engine.id}:json_mode`;
  if (engine.jsonMode && (unsupportedParamsCache.get(jsonKey) || 0) <= Date.now()) {
    body.response_format = { type: 'json_object' };
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    const errObj = { status: resp.status, message: errorBody };

    // Auto-retry once without rejected parameter if HTTP 400
    if (resp.status === 400) {
      if (body.temperature !== undefined && /temperature/i.test(errorBody)) {
        unsupportedParamsCache.set(tempKey, Date.now() + 60 * 60 * 1000);
        return callOpenAiCompatible(params);
      }
      if (body.response_format !== undefined && /response_format|json_object/i.test(errorBody)) {
        unsupportedParamsCache.set(jsonKey, Date.now() + 60 * 60 * 1000);
        return callOpenAiCompatible(params);
      }
      if (body.reasoning_effort !== undefined && /reasoning_effort|reasoning/i.test(errorBody)) {
        unsupportedParamsCache.set(reasoningKey, Date.now() + 60 * 60 * 1000);
        return callOpenAiCompatible(params);
      }
    }

    throw errObj;
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/event-stream') && resp.body) {
    return parseOpenAiSseStream(resp.body, engine);
  }

  // Non-stream fallback or plain JSON
  const json = (await resp.json()) as {
    choices?: Array<{
      message?: { content?: string };
      delta?: { content?: string };
    }>;
    usage?: { prompt_tokens: number; completion_tokens: number };
  };

  let content = json.choices?.[0]?.message?.content || json.choices?.[0]?.delta?.content || '';
  if (engine.stripThinking) {
    content = stripThinkingTags(content);
  }

  return { content, usage: json.usage };
}

async function parseOpenAiSseStream(
  bodyStream: ReadableStream<Uint8Array>,
  engine: CustomEngine
): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const reader = bodyStream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullContent = '';
  let usage: { prompt_tokens: number; completion_tokens: number } | undefined;
  let totalBytes = 0;
  const MAX_BYTES = 5 * 1024 * 1024; // 5 MB response cap

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      totalBytes += value.byteLength;
      if (totalBytes > MAX_BYTES) {
        throw new Error('Provider response exceeded 5MB size limit.');
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':')) continue; // Skip comments/keep-alive

        if (trimmed.startsWith('data:')) {
          const dataStr = trimmed.slice(5).trim();
          if (dataStr === '[DONE]') continue;

          try {
            const parsed = JSON.parse(dataStr);
            const delta = parsed.choices?.[0]?.delta;
            if (delta?.content) {
              fullContent += delta.content;
            }
            if (parsed.usage) {
              usage = parsed.usage;
            }
          } catch {
            // Ignore parse errors on partial frames
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (engine.stripThinking) {
    fullContent = stripThinkingTags(fullContent);
  }

  return { content: fullContent, usage };
}

// --------------------------------------------------------------------------
// Anthropic Provider Adapter
// --------------------------------------------------------------------------

async function callAnthropic(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let url = engine.baseUrl.replace(/\/+$/, '');
  if (!url.endsWith('/v1/messages')) {
    url = `${url}/v1/messages`;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    'User-Agent': 'aistudio-build',
    ...engine.extraHeaders,
  };

  const body: Record<string, unknown> = {
    model,
    system: systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
    max_tokens: engine.maxTokens || 8192,
    stream: engine.stream,
    ...engine.extraBody,
  };

  if (engine.temperature !== null) {
    body.temperature = engine.temperature;
  }

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    throw { status: resp.status, message: errorBody };
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/event-stream') && resp.body) {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('data:')) {
            const dataStr = trimmed.slice(5).trim();
            try {
              const parsed = JSON.parse(dataStr);
              if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
                content += parsed.delta.text;
              }
            } catch {
              // skip non-json
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (engine.stripThinking) {
      content = stripThinkingTags(content);
    }
    return { content };
  }

  const json = (await resp.json()) as {
    content?: Array<{ text?: string }>;
    usage?: { input_tokens: number; output_tokens: number };
  };

  let content = json.content?.map((c) => c.text || '').join('') || '';
  if (engine.stripThinking) {
    content = stripThinkingTags(content);
  }

  const usage = json.usage
    ? { prompt_tokens: json.usage.input_tokens, completion_tokens: json.usage.output_tokens }
    : undefined;

  return { content, usage };
}

// --------------------------------------------------------------------------
// Gemini Custom Adapter (REST direct via API key)
// --------------------------------------------------------------------------

async function callGeminiCustom(params: {
  engine: CustomEngine;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  apiKey: string;
  controller?: { paused: boolean; cancelled: boolean };
}): Promise<{ content: string; usage?: { prompt_tokens: number; completion_tokens: number } }> {
  const { engine, model, systemPrompt, userPrompt, apiKey } = params;

  let base = engine.baseUrl.replace(/\/+$/, '');
  if (!base || base.includes('chat/completions')) {
    base = 'https://generativelanguage.googleapis.com/v1beta';
  }

  const streamSuffix = engine.stream ? ':streamGenerateContent?alt=sse' : ':generateContent';
  const url = `${base}/models/${model}${streamSuffix}`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
    'User-Agent': 'aistudio-build',
    ...engine.extraHeaders,
  };

  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      temperature: engine.temperature !== null ? engine.temperature : undefined,
      maxOutputTokens: engine.maxTokens || undefined,
    },
    ...engine.extraBody,
  };

  const connectAbort = new AbortController();
  const connectTimeout = setTimeout(() => connectAbort.abort(), engine.connectTimeoutMs || 30_000);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: connectAbort.signal,
    });
  } finally {
    clearTimeout(connectTimeout);
  }

  if (!resp.ok) {
    const errorBody = await resp.text().catch(() => '');
    throw { status: resp.status, message: errorBody };
  }

  if (engine.stream && resp.body) {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('data:')) {
            const dataStr = trimmed.slice(5).trim();
            try {
              const parsed = JSON.parse(dataStr);
              const part = parsed.candidates?.[0]?.content?.parts?.[0]?.text;
              if (part) content += part;
            } catch {
              // skip
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (engine.stripThinking) {
      content = stripThinkingTags(content);
    }
    return { content };
  }

  const json = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: { promptTokenCount: number; candidatesTokenCount: number };
  };

  let content = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (engine.stripThinking) {
    content = stripThinkingTags(content);
  }

  const usage = json.usageMetadata
    ? {
        prompt_tokens: json.usageMetadata.promptTokenCount,
        completion_tokens: json.usageMetadata.candidatesTokenCount,
      }
    : undefined;

  return { content, usage };
}
