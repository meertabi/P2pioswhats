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
