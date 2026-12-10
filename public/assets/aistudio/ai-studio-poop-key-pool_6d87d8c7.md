# Poop💩 (beta) key pool: several API keys, fair sharing between users

## Goal
Poop translations currently use one API key (`KIRA_API_KEY`). Every running book job opens up to "concurrency" parallel requests (about 7), so when several users translate at the same time they all fight over one key and everything slows down.

Add a **key pool**:
1. **Up to 5 Poop keys.** The admin can add `KIRA_API_KEY_2` … `KIRA_API_KEY_5` in **Admin → API Keys**. `KIRA_API_KEY` stays as Key 1.
2. **Least busy key first.** Each new translating user is put on the key with the fewest active users.
   - With 4 keys, users 1–4 each get their own key with the full concurrency (for example 7 requests each).
3. **Shared keys are split.** When there are more users than keys, users on the same key split it: each gets `floor(concurrency / usersOnThatKey)` requests (minimum 1). A key never runs more than `concurrency` requests in total.
   - User 5 shares Key 1 with user 1: 3 + 3.
   - User 6 shares Key 2 with user 2: 3 + 3.
   - And so on.
4. **Rebalancing.** When a user finishes, pauses or cancels, the pool rebalances automatically, so no key sits idle while another key is shared. A user left alone on a key gets the full concurrency again.
5. **Bad keys are skipped.** A key that answers 401/403 is paused for 10 minutes and its users move to the other keys; the request is retried on another key instead of failing the book. A key that answers 429 is paused for 30 seconds.
6. **Admin view.** A new "Poop (beta) Key Pool" panel at the top of Admin → API Keys shows, for each key:
   - Ready / In use / Paused;
   - active users;
   - requests running now;
   - requests per user;
   - a **Test all keys** button.

   Key values are never shown or returned by these endpoints.

**Do NOT change anything else.**
- Only one key set means it works exactly like today, plus fair sharing between users.
- Other engines (Pro, Lite, Spitze, Bunny, custom engines) are untouched.
- Keep the masking rule: user-facing text says "Poop💩 (beta)", never Kira.
- All UI text stays English.
- **No voice notes.**

Apply these exact replacements. Each "Replace" text appears exactly once in its file. Then create the 2 new files.


## 1. `server/translate.ts`

Replace:
```ts
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';

```
with:
```ts
import { createEnginesRouter, createCustomEnginesRouter } from './translateAdminRoutes.ts';
import {
  withKiraKeyLease,
  releaseKiraJob,
  parkKiraKey,
  hasHealthyKiraKey,
  getConfiguredKiraKeyNames,
  getFirstKiraApiKey,
  getAllKiraApiKeys,
  getKiraKeyPoolStatus,
  kiraKeySlotNumber,
} from './kiraKeyPool.ts';

```

Replace:
```ts
class KiraFatalConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KiraFatalConfigError';
  }
}
```
with:
```ts
class KiraFatalConfigError extends Error {
  /** true when the Poop API rejected the key itself (HTTP 401/403). */
  authFailed = false;
  constructor(message: string) {
    super(message);
    this.name = 'KiraFatalConfigError';
  }
}
```

Replace:
```ts
  const apiKey = process.env.KIRA_API_KEY?.trim();
  if (!apiKey) {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine API credentials are not configured on the server.');
```
with:
```ts
  const apiKey = getFirstKiraApiKey();
  if (!apiKey) {
    throw new KiraFatalConfigError('Poop💩 (beta) translation engine API credentials are not configured on the server.');
```

Replace:
```ts
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
}): Promise<string> {
  const { apiKey, endpointUrl } = getKiraCredentials();

```
with:
```ts
  controller: { paused: boolean; cancelled: boolean };
  draftOverride?: Partial<EngineConfig>;
  /** Key chosen by the Poop key pool. Defaults to the first configured key. */
  apiKeyOverride?: string;
}): Promise<string> {
  const creds = getKiraCredentials();
  const apiKey = params.apiKeyOverride || creds.apiKey;
  const endpointUrl = creds.endpointUrl;

```

Replace:
```ts
      if (res.status === 401 || res.status === 403) {
        throw new KiraFatalConfigError(
          'Poop💩 (beta) translation engine API credentials are invalid or unauthorized.'
        );
      }
```
with:
```ts
      if (res.status === 401 || res.status === 403) {
        const authErr = new KiraFatalConfigError(
          'Poop💩 (beta) translation engine API credentials are invalid or unauthorized.'
        );
        authErr.authFailed = true;
        throw authErr;
      }
```

Replace:
```ts
function kiraRuntime(): JsonEngineRuntime {
  return {
    callOnce: async (p) => callKiraStreamingOnce(p),
```
with:
```ts
/**
 * One Poop request through the key pool: the job's own key, inside the job's fair share.
 * A rejected key (401/403) is paused for 10 minutes and the request is retried on another key;
 * a rate-limited key (429) is paused for 30 seconds.
 */
async function callKiraPooled(p: {
  systemPrompt: string;
  userPrompt: string;
  controller: { paused: boolean; cancelled: boolean };
}): Promise<string> {
  return withKiraKeyLease(p.controller, getKiraConcurrency(), async (apiKey, keyName) => {
    try {
      return await callKiraStreamingOnce({ ...p, apiKeyOverride: apiKey || undefined });
    } catch (err) {
      if (keyName && err instanceof KiraFatalConfigError && err.authFailed) {
        parkKiraKey(keyName, 10 * 60_000, 'key rejected');
        if (hasHealthyKiraKey()) {
          throw new Error('Poop💩 (beta) key unavailable, retrying on another key.');
        }
      }
      const status = (err as { httpStatus?: number } | null)?.httpStatus;
      if (keyName && status === 429) {
        parkKiraKey(keyName, 30_000, 'rate limited');
      }
      throw err;
    }
  });
}

function kiraRuntime(): JsonEngineRuntime {
  return {
    callOnce: async (p) => callKiraPooled(p),
```

Replace:
```ts
  } finally {
    activeJobControllers.delete(jobId);
    lastJobMetaCloudSyncAt.delete(jobId);
    lastCheckpointCloudSyncAt.delete(jobId);
  }
}
```
with:
```ts
  } finally {
    releaseKiraJob(controller);
    activeJobControllers.delete(jobId);
    lastJobMetaCloudSyncAt.delete(jobId);
    lastCheckpointCloudSyncAt.delete(jobId);
  }
}
```

Replace:
```ts
        kiraConfigured: Boolean(
          process.env.KIRA_API_KEY?.trim() &&
```
with:
```ts
        kiraConfigured: Boolean(
          getFirstKiraApiKey() &&
```

Replace:
```ts
export function createKhuljasimsimTranslateRouter(): express.Router {
  const router = express.Router();
  router.use(requireAdmin);

```
with:
```ts
export function createKhuljasimsimTranslateRouter(): express.Router {
  const router = express.Router();
  router.use(requireAdmin);

  // Poop💩 (beta) key pool: live usage per key (key values are never returned)
  router.get('/poop-key-pool', (_req, res) => {
    const capacity = getKiraConcurrency();
    res.json({ capacity, keys: getKiraKeyPoolStatus(capacity) });
  });

  // Poop💩 (beta) key pool: send one tiny request with every configured key
  router.post('/poop-key-pool/test', async (_req, res) => {
    const names = getConfiguredKiraKeyNames();
    const allKeys = getAllKiraApiKeys();
    const results = await Promise.all(
      names.map(async (name) => {
        const started = Date.now();
        const ctrl = { paused: false, cancelled: false };
        const timer = setTimeout(() => {
          ctrl.cancelled = true;
        }, 45_000);
        try {
          await callKiraStreamingOnce({
            systemPrompt: 'Reply with the single word OK.',
            userPrompt: 'OK',
            controller: ctrl,
            apiKeyOverride: (process.env[name] || '').trim(),
          });
          return { slot: kiraKeySlotNumber(name), ok: true, ms: Date.now() - started };
        } catch (err) {
          const raw = ctrl.cancelled ? 'No answer within 45 seconds.' : err instanceof Error ? err.message : String(err);
          return {
            slot: kiraKeySlotNumber(name),
            ok: false,
            ms: Date.now() - started,
            error: scrubSecretsFromString(raw, allKeys).slice(0, 300),
          };
        } finally {
          clearTimeout(timer);
        }
      })
    );
    res.json({ results });
  });

```

Replace:
```ts
  ENGINE_PRESETS,
  type CustomEngine,
} from './customEngines.ts';
```
with:
```ts
  ENGINE_PRESETS,
  scrubSecretsFromString,
  type CustomEngine,
} from './customEngines.ts';
```


## 2. `server/translateAdminRoutes.ts`

Replace:
```ts
import { GoogleGenAI } from '@google/genai';

```
with:
```ts
import { GoogleGenAI } from '@google/genai';
import { getFirstKiraApiKey, getAllKiraApiKeys } from './kiraKeyPool.ts';

```

Replace:
```ts
    } else if (tier === 'poop') {
      keyConfigured = Boolean(
        process.env.KIRA_API_KEY?.trim() &&
```
with:
```ts
    } else if (tier === 'poop') {
      keyConfigured = Boolean(
        getFirstKiraApiKey() &&
```

Replace:
```ts
          process.env.KIRA_API_KEY || '',
        ]),
```
with:
```ts
          ...getAllKiraApiKeys(),
        ]),
```


## 3. `server/adminSecrets.ts`

Replace:
```ts
  'KIRA_API_KEY',
  'KIRA_API_URL',
```
with:
```ts
  'KIRA_API_KEY',
  'KIRA_API_KEY_2',
  'KIRA_API_KEY_3',
  'KIRA_API_KEY_4',
  'KIRA_API_KEY_5',
  'KIRA_API_URL',
```


## 4. `server/routes.ts`

Replace:
```ts
        key: 'KIRA_API_KEY',
        label: 'Poop API Key (Kira)',
        category: 'translations',
        description: 'Kira API key exclusively for the Poop (beta) translation engine.',
```
with:
```ts
        key: 'KIRA_API_KEY',
        label: 'Poop API Key 1 (Kira)',
        category: 'translations',
        description: 'Kira API key exclusively for the Poop (beta) translation engine. Add more keys below (Key 2-5) to share the load between users.',
```

Replace:
```ts
      { key: 'KIRA_API_URL', label: 'Poop API URL (Kira)',
```
with:
```ts
      { key: 'KIRA_API_KEY_2', label: 'Poop API Key 2 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_3', label: 'Poop API Key 3 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_4', label: 'Poop API Key 4 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_KEY_5', label: 'Poop API Key 5 (Kira)', category: 'translations', description: 'Optional extra Poop key. New users are placed on the least busy key automatically.' },
      { key: 'KIRA_API_URL', label: 'Poop API URL (Kira)',
```


## 5. `src/components/AdminApiKeysTab.tsx`

Replace:
```tsx
import { useToast } from '../context/ToastContext.tsx';

```
with:
```tsx
import { useToast } from '../context/ToastContext.tsx';
import { AdminPoopKeyPoolPanel } from './AdminPoopKeyPoolPanel.tsx';

```

Replace:
```tsx
      {loading && keysList.length === 0 ? (
```
with:
```tsx
      <AdminPoopKeyPoolPanel />

      {loading && keysList.length === 0 ? (
```


## 6. New file `server/kiraKeyPool.ts`
Create it with exactly this content:
```ts
/**
 * Poop💩 (beta) API key pool with fair-share scheduling.
 *
 * - The admin can add up to 5 Poop API keys: KIRA_API_KEY, KIRA_API_KEY_2 … KIRA_API_KEY_5.
 * - Every running translation job is put on the key that currently has the fewest jobs.
 * - One key never runs more than `capacity` requests at the same time
 *   (capacity = the Poop engine "concurrency" setting, e.g. 7).
 * - Jobs that share a key split it: each job may run floor(capacity / jobsOnThatKey) requests (minimum 1).
 *   Example with 4 keys and capacity 7:
 *     users 1-4 each get their own key (7 requests each);
 *     user 5 joins key 1 -> user 1 and user 5 get 3 requests each;
 *     user 6 joins key 2 -> user 2 and user 6 get 3 requests each; and so on.
 * - When a job ends, the remaining jobs are rebalanced, so a key never stays idle while another key is shared.
 * - A key that answers 401/403 is parked for 10 minutes, a key that answers 429 for 30 seconds.
 *   Its jobs move to the other keys automatically.
 *
 * Key values are never returned by any status function.
 */

export const KIRA_KEY_ENV_NAMES = [
  'KIRA_API_KEY',
  'KIRA_API_KEY_2',
  'KIRA_API_KEY_3',
  'KIRA_API_KEY_4',
  'KIRA_API_KEY_5',
] as const;

type JobToken = object;
type JobControl = { paused?: boolean; cancelled?: boolean };

interface KeyState {
  inFlight: number;
  jobs: Set<JobToken>;
  parkedUntil: number;
  parkedReason: string;
}

interface JobState {
  keyName: string | null;
  inFlight: number;
  lastActiveAt: number;
}

const keyStates = new Map<string, KeyState>();
const jobStates = new Map<JobToken, JobState>();
let waiters: Array<() => void> = [];

/** A job with no request in flight and no activity for this long is dropped (safety net). */
const IDLE_RELEASE_MS = 3 * 60_000;
/** Waiting requests re-check their slot at least this often. */
const WAIT_POLL_MS = 1_000;

function keyState(name: string): KeyState {
  let s = keyStates.get(name);
  if (!s) {
    s = { inFlight: 0, jobs: new Set(), parkedUntil: 0, parkedReason: '' };
    keyStates.set(name, s);
  }
  return s;
}

export function kiraKeySlotNumber(name: string): number {
  return (KIRA_KEY_ENV_NAMES as readonly string[]).indexOf(name) + 1;
}

/** Env names of the configured keys in admin order. The same key pasted twice counts once. */
export function getConfiguredKiraKeyNames(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of KIRA_KEY_ENV_NAMES) {
    const value = (process.env[name] || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(name);
  }
  return out;
}

/** First configured key (used by admin tests and "is Poop configured" checks). */
export function getFirstKiraApiKey(): string {
  const name = getConfiguredKiraKeyNames()[0];
  return name ? (process.env[name] || '').trim() : '';
}

export function getAllKiraApiKeys(): string[] {
  return getConfiguredKiraKeyNames().map((n) => (process.env[n] || '').trim());
}

function isParked(name: string, now: number): boolean {
  return keyState(name).parkedUntil > now;
}

/** Healthy keys. If every key is parked, all configured keys are used anyway (retries still apply). */
function usableKeyNames(now = Date.now()): string[] {
  const configured = getConfiguredKiraKeyNames();
  const healthy = configured.filter((n) => !isParked(n, now));
  return healthy.length > 0 ? healthy : configured;
}

export function hasHealthyKiraKey(): boolean {
  const now = Date.now();
  return getConfiguredKiraKeyNames().some((n) => !isParked(n, now));
}

function notifyAll(): void {
  const list = waiters;
  waiters = [];
  for (const fn of list) fn();
}

function detach(job: JobToken, st: JobState): void {
  if (st.keyName) {
    keyState(st.keyName).jobs.delete(job);
    st.keyName = null;
  }
}

function rebalance(): void {
  const now = Date.now();

  // Safety net: drop jobs that were never released and have gone idle.
  for (const [job, st] of jobStates) {
    if (st.inFlight === 0 && now - st.lastActiveAt > IDLE_RELEASE_MS) {
      detach(job, st);
      jobStates.delete(job);
    }
  }

  const usable = usableKeyNames(now);
  const usableSet = new Set(usable);

  // Take jobs off keys that were removed or parked (their in-flight requests finish normally).
  for (const [name, s] of keyStates) {
    if (usableSet.has(name)) continue;
    for (const job of s.jobs) {
      const st = jobStates.get(job);
      if (st) st.keyName = null;
    }
    s.jobs.clear();
  }

  if (usable.length === 0) {
    notifyAll();
    return;
  }

  // Place unassigned jobs on the key with the fewest jobs (ties: fewest requests in flight, then key order).
  for (const [job, st] of jobStates) {
    if (st.keyName) continue;
    let best = usable[0];
    for (const name of usable) {
      const a = keyState(name);
      const b = keyState(best);
      if (a.jobs.size < b.jobs.size || (a.jobs.size === b.jobs.size && a.inFlight < b.inFlight)) {
        best = name;
      }
    }
    keyState(best).jobs.add(job);
    st.keyName = best;
  }

  // Level the keys: job counts may differ by at most 1. The newest job on the busiest key moves.
  for (let guard = 0; guard < 100; guard += 1) {
    let busiest = usable[0];
    let idlest = usable[0];
    for (const name of usable) {
      if (keyState(name).jobs.size > keyState(busiest).jobs.size) busiest = name;
      if (keyState(name).jobs.size < keyState(idlest).jobs.size) idlest = name;
    }
    const from = keyState(busiest);
    const to = keyState(idlest);
    if (from.jobs.size - to.jobs.size < 2) break;
    const movers = [...from.jobs];
    const job = movers[movers.length - 1];
    from.jobs.delete(job);
    to.jobs.add(job);
    const st = jobStates.get(job);
    if (st) st.keyName = idlest;
  }

  notifyAll();
}

function jobShare(st: JobState, capacity: number): number {
  if (!st.keyName) return 0;
  const jobsOnKey = Math.max(1, keyState(st.keyName).jobs.size);
  return Math.max(1, Math.floor(capacity / jobsOnKey));
}

function waitForChange(): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, WAIT_POLL_MS);
    waiters.push(finish);
  });
}

/**
 * Runs one Poop request for a job, on that job's key, inside the job's fair share.
 * `job` must be the same object for the whole job (the job controller is used).
 * `run` receives the API key to use ('' when no key is configured; the caller then reports
 * the normal "not configured" error).
 */
export async function withKiraKeyLease<T>(
  job: JobControl,
  capacity: number,
  run: (apiKey: string, keyName: string) => Promise<T>
): Promise<T> {
  const cap = Math.max(1, Math.floor(Number(capacity)) || 1);
  let st = jobStates.get(job);
  if (!st) {
    st = { keyName: null, inFlight: 0, lastActiveAt: Date.now() };
    jobStates.set(job, st);
    rebalance();
  }

  for (;;) {
    if (job.cancelled) throw new Error('JOB_CANCELLED');
    if (job.paused) throw new Error('JOB_PAUSED');
    st.lastActiveAt = Date.now();
    if (!jobStates.has(job)) {
      jobStates.set(job, st);
      st.keyName = null;
    }
    if (!st.keyName || !usableKeyNames().includes(st.keyName)) {
      rebalance();
    }
    if (!st.keyName) break; // no key configured at all
    const ks = keyState(st.keyName);
    if (st.inFlight < jobShare(st, cap) && ks.inFlight < cap) break;
    await waitForChange();
  }

  const keyName = st.keyName;
  if (!keyName) {
    return run('', '');
  }
  const ks = keyState(keyName);
  ks.inFlight += 1;
  st.inFlight += 1;
  try {
    return await run((process.env[keyName] || '').trim(), keyName);
  } finally {
    ks.inFlight = Math.max(0, ks.inFlight - 1);
    st.inFlight = Math.max(0, st.inFlight - 1);
    st.lastActiveAt = Date.now();
    notifyAll();
  }
}

/** Call when a job stops (finished, paused, failed or cancelled). */
export function releaseKiraJob(job: JobToken): void {
  const st = jobStates.get(job);
  if (!st) return;
  detach(job, st);
  jobStates.delete(job);
  rebalance();
}

/** Temporarily stop using a key (e.g. 401/403 or 429). Its jobs move to other keys. */
export function parkKiraKey(name: string, ms: number, reason: string): void {
  if (!name) return;
  const s = keyState(name);
  s.parkedUntil = Math.max(s.parkedUntil, Date.now() + Math.max(0, ms));
  s.parkedReason = reason;
  rebalance();
}

export interface KiraKeyPoolSlotStatus {
  slot: number;
  envName: string;
  configured: boolean;
  duplicateOfEarlierSlot: boolean;
  parked: boolean;
  parkedSeconds: number;
  parkedReason: string;
  activeJobs: number;
  requestsInFlight: number;
  requestsPerJob: number;
}

export function getKiraKeyPoolStatus(capacity: number): KiraKeyPoolSlotStatus[] {
  const cap = Math.max(1, Math.floor(Number(capacity)) || 1);
  const now = Date.now();
  const configured = new Set(getConfiguredKiraKeyNames());
  return KIRA_KEY_ENV_NAMES.map((name, idx) => {
    const hasValue = Boolean((process.env[name] || '').trim());
    const s = keyState(name);
    const parked = configured.has(name) && s.parkedUntil > now;
    const jobsOnKey = configured.has(name) ? s.jobs.size : 0;
    return {
      slot: idx + 1,
      envName: name,
      configured: configured.has(name),
      duplicateOfEarlierSlot: hasValue && !configured.has(name),
      parked,
      parkedSeconds: parked ? Math.ceil((s.parkedUntil - now) / 1000) : 0,
      parkedReason: parked ? s.parkedReason : '',
      activeJobs: jobsOnKey,
      requestsInFlight: s.inFlight,
      requestsPerJob: jobsOnKey > 0 ? Math.max(1, Math.floor(cap / jobsOnKey)) : cap,
    };
  });
}

/** Test helper: forget all jobs and parked states. */
export function __resetKiraKeyPoolForTests(): void {
  keyStates.clear();
  jobStates.clear();
  notifyAll();
}
```


## 7. New file `src/components/AdminPoopKeyPoolPanel.tsx`
Create it with exactly this content:
```tsx
import React, { useCallback, useEffect, useState } from 'react';
import { Layers, Loader2, PlayCircle, RefreshCw } from 'lucide-react';
import { adminApiRequest } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

interface PoolSlot {
  slot: number;
  envName: string;
  configured: boolean;
  duplicateOfEarlierSlot: boolean;
  parked: boolean;
  parkedSeconds: number;
  parkedReason: string;
  activeJobs: number;
  requestsInFlight: number;
  requestsPerJob: number;
}

interface PoolResponse {
  capacity: number;
  keys: PoolSlot[];
}

interface TestResult {
  slot: number;
  ok: boolean;
  ms: number;
  error?: string;
}

/** Live view of the Poop💩 (beta) key pool: which key serves how many users, plus a one-click key test. */
export function AdminPoopKeyPoolPanel() {
  const { showToast } = useToast();
  const [pool, setPool] = useState<PoolResponse | null>(null);
  const [testing, setTesting] = useState(false);
  const [tests, setTests] = useState<Record<number, TestResult>>({});

  const load = useCallback(async () => {
    try {
      const res = await adminApiRequest<PoolResponse>('/khuljasimsim/translate/poop-key-pool');
      setPool(res);
    } catch {
      // keep the last known state
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(id);
  }, [load]);

  const runTest = async () => {
    setTesting(true);
    try {
      const res = await adminApiRequest<{ results: TestResult[] }>('/khuljasimsim/translate/poop-key-pool/test', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const map: Record<number, TestResult> = {};
      for (const r of res.results || []) map[r.slot] = r;
      setTests(map);
      const okCount = (res.results || []).filter((r) => r.ok).length;
      showToast(`${okCount} of ${(res.results || []).length} Poop keys are working.`, okCount ? 'success' : 'error');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Key test failed.', 'error');
    } finally {
      setTesting(false);
    }
  };

  const configured = pool?.keys.filter((k) => k.configured) ?? [];

  return (
    <div className="rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#00A884]" />
            Poop (beta) Key Pool
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Each new user gets the least busy key. Users who share a key split its {pool?.capacity ?? '…'} parallel requests.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            disabled={testing || configured.length === 0}
            onClick={() => void runTest()}
            className="px-3 py-1.5 rounded-lg bg-[#00A884] hover:bg-[#008F6F] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-3.5 h-3.5" />}
            Test all keys
          </button>
        </div>
      </div>

      <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {(pool?.keys ?? []).map((k) => {
          const t = tests[k.slot];
          let status = 'Not set';
          let tone = 'bg-slate-500/10 text-slate-500 dark:text-slate-400';
          if (k.duplicateOfEarlierSlot) {
            status = 'Same as an earlier key';
            tone = 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
          } else if (k.parked) {
            status = `Paused ${k.parkedSeconds}s (${k.parkedReason})`;
            tone = 'bg-red-500/15 text-red-700 dark:text-red-300';
          } else if (k.configured) {
            status = k.activeJobs > 0 ? 'In use' : 'Ready';
            tone = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
          }
          return (
            <div
              key={k.slot}
              className="p-3 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200/80 dark:border-slate-700/70 space-y-1.5"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">Key {k.slot}</span>
                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${tone}`}>{status}</span>
              </div>
              <code className="block text-[10px] font-mono text-slate-500 dark:text-slate-400">{k.envName}</code>
              {k.configured && (
                <div className="text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
                  <div>
                    Active users: <span className="font-mono font-semibold">{k.activeJobs}</span>
                  </div>
                  <div>
                    Requests now: <span className="font-mono font-semibold">{k.requestsInFlight}</span> / {pool?.capacity}
                  </div>
                  <div>
                    Per user: <span className="font-mono font-semibold">{k.requestsPerJob}</span>
                  </div>
                </div>
              )}
              {t && (
                <div
                  className={`text-[11px] font-semibold ${
                    t.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                  }`}
                  title={t.error || ''}
                >
                  {t.ok ? `Test OK (${(t.ms / 1000).toFixed(1)}s)` : `Test failed: ${(t.error || '').slice(0, 80)}`}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
```


## Verify
1. `npm run lint` (`tsc --noEmit`) and `npm run build` pass.
2. **Admin → API Keys:**
   - "Poop API Key 1 (Kira)" plus new fields for Key 2–5 are shown.
   - The "Poop (beta) Key Pool" panel is at the top.
3. Paste the extra keys into Key 2, Key 3 and Key 4 and save. The panel shows Key 1–4 as "Ready".
4. Press **Test all keys**. Each working key shows "Test OK".
5. Start Poop translations from 2 different devices/users at the same time. The panel shows them on 2 different keys ("Active users: 1" each, per user = concurrency).
6. With 4 keys and 5 users, one key shows "Active users: 2" and "Per user: 3" (when concurrency = 7). When one of those users finishes, the other goes back to 7.
7. An invalid key shows "Paused … (key rejected)" and the books on it continue on the other keys.
