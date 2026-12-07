/**
 * GBrain memory bridge for Miko (P2P Buddy).
 *
 * Talks to a self-hosted GBrain server (https://gbrain.fun — the Railway
 * "GBrain Agentic Memory" template) over its Streamable HTTP MCP endpoint
 * (`POST {GBRAIN_URL}/mcp`) using the MEMORY_VERBS v1 surface.
 *
 * Design rules (important):
 *  - FAIL-OPEN: if GBrain is not configured, slow, or broken, Miko keeps
 *    replying exactly like before. Memory is an upgrade, never a dependency.
 *  - NO CROSS-USER LEAKAGE: every fact is written under a per-user entity
 *    namespace (`p2p-user-<id>`) and recalled with an `entity` filter, so one
 *    user's brain page can never surface in another user's chat.
 *  - NO ROUND-TRIP TAX: at most one `recall` before the Groq call and one
 *    `remember` after it, both under short timeouts.
 *  - ONLY server->server. GBRAIN_URL / GBRAIN_TOKEN are never exposed to the
 *    browser (no VITE_ prefix).
 */
import crypto from 'node:crypto';
import { db } from './db.ts';

const DEFAULT_TIMEOUT_MS = 6000;
const MAX_RECALL_FACTS = 12;
const RECALL_LOOKBACK_MS = 1000 * 60 * 60 * 24 * 120; // 120 days
const ENTITY_PREFIX = 'p2p-user-';

type GbrainConfig = {
  url: string;
  token: string;
  timeoutMs: number;
};

let cachedConfig: { value: GbrainConfig | null; expiresAt: number } | null = null;
let warnedMissing = false;

function normalizeUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  if (!/\/mcp$/i.test(url)) url = `${url}/mcp`;
  return url;
}

export function getGbrainConfig(): GbrainConfig | null {
  if (cachedConfig && cachedConfig.expiresAt > Date.now()) {
    return cachedConfig.value;
  }
  const rawUrl = process.env.GBRAIN_URL;
  const rawToken = process.env.GBRAIN_TOKEN;
  let value: GbrainConfig | null = null;
  if (rawUrl && rawUrl.trim() && rawToken && rawToken.trim()) {
    const timeout = Number(process.env.GBRAIN_TIMEOUT_MS);
    value = {
      url: normalizeUrl(rawUrl),
      token: rawToken.trim(),
      timeoutMs:
        Number.isFinite(timeout) && timeout > 1000 ? Math.min(timeout, 20000) : DEFAULT_TIMEOUT_MS,
    };
  } else if (!warnedMissing) {
    warnedMissing = true;
    console.log('[gbrain] disabled (set GBRAIN_URL + GBRAIN_TOKEN to enable Miko long-term memory)');
  }
  cachedConfig = { value, expiresAt: Date.now() + 30_000 };
  return value;
}

export function isGbrainConfigured(): boolean {
  return getGbrainConfig() !== null;
}

/** Reset the cached config (used by tests / after env changes). */
export function resetGbrainConfigCache(): void {
  cachedConfig = null;
  warnedMissing = false;
}

/**
 * One MCP `tools/call` over Streamable HTTP. Accepts either a plain JSON
 * response or an SSE (`text/event-stream`) response, since some proxies
 * force streaming.
 */
async function callGbrainTool(
  tool: string,
  args: Record<string, unknown>,
  config?: GbrainConfig
): Promise<Record<string, unknown> | null> {
  const cfg = config ?? getGbrainConfig();
  if (!cfg) return null;

  const body = {
    jsonrpc: '2.0',
    id: crypto.randomUUID(),
    method: 'tools/call',
    params: { name: tool, arguments: args },
  };

  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });

  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`gbrain ${tool} HTTP ${res.status}: ${raw.slice(0, 200)}`);
  }

  const jsonText = raw.trim().startsWith('{')
    ? raw
    : raw
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .filter((line) => line && line !== '[DONE]')
        .pop() || '';

  if (!jsonText) return null;
  const envelope = JSON.parse(jsonText) as {
    result?: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content?: Array<{ type?: string; text?: string }>;
    };
    error?: { message?: string };
  };

  if (envelope.error) {
    throw new Error(`gbrain ${tool} error: ${envelope.error.message || 'unknown'}`);
  }
  const result = envelope.result;
  if (!result) return null;
  if (result.structuredContent) return result.structuredContent;

  const textPart = result.content?.find((c) => typeof c.text === 'string')?.text;
  if (!textPart) return null;
  try {
    return JSON.parse(textPart) as Record<string, unknown>;
  } catch {
    return { text: textPart };
  }
}

// ---------------------------------------------------------------------------
// Entity identity
// ---------------------------------------------------------------------------

function userEntitySlug(userId: string): string {
  // Slugs stay stable forever; the readable username is only for the card title.
  return `${ENTITY_PREFIX}${userId}`;
}

function getUserIdentity(userId: string): { slug: string; title: string } {
  const row = db
    .prepare('SELECT display_name, username FROM profiles WHERE id = ?')
    .get(userId) as { display_name: string; username: string } | undefined;
  const title = (row?.display_name || row?.username || 'P2P user').slice(0, 80);
  return { slug: userEntitySlug(userId), title };
}

// ---------------------------------------------------------------------------
// Recall — called BEFORE the Groq completion
// ---------------------------------------------------------------------------

export type MemoryHint = {
  /** Number of memory facts injected into the prompt. */
  count: number;
  /** Block of text to append to the system prompt (empty when nothing found). */
  promptBlock: string;
  entitySlug: string;
};

/**
 * Recall what Miko knows about this user. Returns an empty hint when GBrain is
 * off, unreachable, or has nothing yet — never throws.
 */
export async function recallUserMemory(params: {
  userId: string;
  /** Kept for API symmetry / future semantic ranking; currently unused by design. */
  question?: string;
}): Promise<MemoryHint> {
  const empty: MemoryHint = { count: 0, promptBlock: '', entitySlug: userEntitySlug(params.userId) };
  const cfg = getGbrainConfig();
  if (!cfg) return empty;

  try {
    const { slug } = getUserIdentity(params.userId);
    const since = new Date(Date.now() - RECALL_LOOKBACK_MS).toISOString();
    // NOTE: deliberately NO `question` here. On a brain without an embedding key
    // (keyword-only mode) GBrain's fact-admission floor can filter out real
    // facts, and the call is slower. Plain entity recall returns the newest
    // facts, which is exactly what a companion needs; Miko picks what's relevant
    // from the block. Verified live against GBrain 0.60.311.0.
    const result = await callGbrainTool(
      'recall',
      {
        entity: slug,
        since,
        limit: MAX_RECALL_FACTS,
      },
      cfg
    );
    if (!result) return empty;

    const facts = Array.isArray(result.facts)
      ? (result.facts as Array<{ fact?: unknown; valid_until?: unknown; kind?: unknown }>)
      : [];
    const now = Date.now();
    const lines = facts
      .filter((f) => typeof f.fact === 'string' && (f.fact as string).trim().length > 0)
      .filter((f) => {
        // Skip facts with an ISO valid_until in the past (preferences that expired).
        const until = typeof f.valid_until === 'string' ? Date.parse(f.valid_until) : NaN;
        return !Number.isFinite(until) || until > now;
      })
      .slice(0, MAX_RECALL_FACTS)
      .map((f) => `- ${(f.fact as string).trim().slice(0, 400)}`);

    if (lines.length === 0) return empty;

    return {
      count: lines.length,
      entitySlug: slug,
      promptBlock: [
        'LONG-TERM MEMORY ABOUT THIS USER (from your shared brain — verified facts you saved in earlier conversations):',
        ...lines,
        'Use these naturally, the way a real partner remembers: bring them up only when it fits, never list them back as a database.',
      ].join('\n'),
    };
  } catch (err) {
    console.warn('[gbrain] recall failed:', err instanceof Error ? err.message : err);
    return empty;
  }
}

// ---------------------------------------------------------------------------
// Remember — called AFTER a successful reply
// ---------------------------------------------------------------------------

const SENSITIVE_RE =
  /(password|passcode|\botp\b|\bcvv\b|\bpin\b|api[_-]?key|secret|token|private[_\s-]?key|seed phrase|mnemonic|aadhaar|cnic|\biban\b|card number)/i;

export type RememberInput = {
  userId: string;
  userText: string;
  assistantText: string;
  conversationId: string;
};

/**
 * Fire-and-forget: persist at most one distilled fact per turn.
 * The single fact the model extracts is the only thing written, so the brain
 * doesn't fill up with chat transcript. Never throws.
 */
export async function rememberFromTurn(input: RememberInput): Promise<void> {
  const cfg = getGbrainConfig();
  if (!cfg) return;
  if (process.env.GBRAIN_REMEMBER === 'false') return;

  const userText = (input.userText || '').trim();
  if (userText.length < 12) return;
  if (SENSITIVE_RE.test(userText)) return; // never store secrets/PII-looking strings

  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!groqKey) return;

  try {
    const extracted = await extractFactWithGroq(groqKey, userText, input.assistantText);
    if (!extracted) return;

    const { slug } = getUserIdentity(input.userId);
    const today = new Date().toISOString().slice(0, 10);

    const result = await callGbrainTool(
      'remember',
      {
        fact: extracted.fact.slice(0, 400),
        entity: slug,
        kind: extracted.kind,
        provenance: `p2p chats conversation ${input.conversationId}, ${today} (user said it directly)`,
        ...(process.env.GBRAIN_REMEMBER_PRIVATE === 'true' ? { visibility: 'private' } : {}),
      },
      cfg
    );

    if (result && result.status) {
      console.log(`[gbrain] remember ${String(result.status)} for ${slug}`);
    }
  } catch (err) {
    console.warn('[gbrain] remember failed:', err instanceof Error ? err.message : err);
  }
}

const EXTRACT_KINDS = ['event', 'preference', 'commitment', 'belief', 'fact'] as const;
export type ExtractKind = (typeof EXTRACT_KINDS)[number];

const NON_ENGLISH_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u097F\u3040-\u30FF\u4E00-\u9FFF\uFB50-\uFDFF\uFE70-\uFEFF]/;

async function translateFactToEnglish(groqKey: string, rawFact: string): Promise<string | null> {
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${groqKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'llama-3.1-8b-instant',
        messages: [
          {
            role: 'user',
            content: [
              'Translate this user memory claim into concise, natural English using ONLY Latin/ASCII letters.',
              'Keep character/user proper names transliterated in English letters. Return ONLY JSON: {"fact": "<english claim>"}',
              '',
              rawFact.slice(0, 500),
            ].join('\n'),
          },
        ],
        temperature: 0.1,
        max_completion_tokens: 140,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = (data.choices?.[0]?.message?.content || '').trim();
    if (!text) return null;
    const parsed = JSON.parse(text) as { fact?: unknown };
    if (typeof parsed.fact !== 'string') return null;
    const clean = parsed.fact.replace(/\s+/g, ' ').trim();
    if (!clean || NON_ENGLISH_SCRIPT_RE.test(clean)) return null;
    return clean;
  } catch {
    return null;
  }
}

async function extractFactWithGroq(
  groqKey: string,
  userText: string,
  assistantText: string
): Promise<{ fact: string; kind: ExtractKind } | null> {
  const prompt = [
    'Extract AT MOST ONE durable fact about the USER worth remembering long-term',
    '(their name, preferences, ongoing projects, important dates, commitments, key life events).',
    'Skip small talk, questions, greetings, one-off moods, and anything the assistant said about itself.',
    'Never include passwords, keys, OTPs, card/bank numbers or ID numbers.',
    'LANGUAGE RULE (MANDATORY): ALWAYS write "fact" strictly in clear, simple ENGLISH (Latin/ASCII script ONLY), even if the user wrote in Urdu, Roman Urdu, Hindi, or any other language. Translate all Urdu/Roman Urdu phrases into English; transliterate only names in English letters.',
    'If nothing is worth remembering, return {"fact": null}.',
    'Respond ONLY with JSON: {"fact": "<one short third-person claim in English>", "kind": "event|preference|commitment|belief|fact"}',
    '',
    `USER MESSAGE: ${userText.slice(0, 1200)}`,
    `MIKO REPLIED: ${assistantText.slice(0, 600)}`,
  ].join('\n');

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${groqKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'llama-3.1-8b-instant',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      max_completion_tokens: 160,
      response_format: { type: 'json_object' },
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;

  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const raw = (data.choices?.[0]?.message?.content || '').trim();
  if (!raw) return null;
  let parsed: { fact?: unknown; kind?: unknown };
  try {
    parsed = JSON.parse(raw) as { fact?: unknown; kind?: unknown };
  } catch {
    return null;
  }
  if (typeof parsed.fact !== 'string') return null;
  let fact = parsed.fact.replace(/\s+/g, ' ').trim();
  if (NON_ENGLISH_SCRIPT_RE.test(fact)) {
    const english = await translateFactToEnglish(groqKey, fact);
    if (!english) return null;
    fact = english;
  }
  if (fact.length < 8 || fact.length > 400) return null;
  const kind = EXTRACT_KINDS.includes(parsed.kind as ExtractKind)
    ? (parsed.kind as ExtractKind)
    : 'fact';
  return { fact, kind };
}

/**
 * Directly persist a verified English-only operational fact for a user (e.g. free key usage / cooldown)
 * so GBrain Cloudflare English embeddings always index it cleanly without storing secret codes.
 */
export async function rememberFactDirect(params: {
  userId: string;
  fact: string;
  kind?: ExtractKind;
  provenance: string;
}): Promise<void> {
  const cfg = getGbrainConfig();
  if (!cfg) return;
  if (process.env.GBRAIN_REMEMBER === 'false') return;

  const cleanFact = (params.fact || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (cleanFact.length < 8 || NON_ENGLISH_SCRIPT_RE.test(cleanFact)) return;

  try {
    const { slug } = getUserIdentity(params.userId);
    const result = await callGbrainTool(
      'remember',
      {
        fact: cleanFact,
        entity: slug,
        kind: params.kind ?? 'event',
        provenance: params.provenance.slice(0, 240),
        ...(process.env.GBRAIN_REMEMBER_PRIVATE === 'true' ? { visibility: 'private' } : {}),
      },
      cfg
    );
    if (result && result.status) {
      console.log(`[gbrain] remember ${String(result.status)} for ${slug}`);
    }
  } catch (err) {
    console.warn('[gbrain] rememberFactDirect failed:', err instanceof Error ? err.message : err);
  }
}

// ---------------------------------------------------------------------------
// Admin/debug status (safe: no token)
// ---------------------------------------------------------------------------

export async function getGbrainHealth(): Promise<{
  configured: boolean;
  reachable: boolean;
  latencyMs: number | null;
  error?: string;
}> {
  const cfg = getGbrainConfig();
  if (!cfg) return { configured: false, reachable: false, latencyMs: null };
  const started = Date.now();
  try {
    await callGbrainTool('entity', { name: 'p2p-healthcheck-nonexistent' }, cfg);
    return { configured: true, reachable: true, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message.slice(0, 200) : 'unknown',
    };
  }
}
