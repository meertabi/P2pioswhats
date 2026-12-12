/**
 * Fair-share API key pool scheduler used by built-in JSON engines (Poop & Nova).
 *
 * - Up to 5 keys per pool (`KIRA_API_KEY..5` for Poop, `NOVA_API_KEY..5` for Nova).
 * - Every running translation job is assigned to the key with the fewest jobs.
 * - One key never runs more than `capacity` parallel requests.
 * - Jobs sharing a key split capacity cleanly (`floor(capacity / jobsOnKey)`, min 1).
 * - 401/403 parks a key for 10 minutes; 429 parks it for 30 seconds; jobs rebalance.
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

export const NOVA_KEY_ENV_NAMES = [
  'NOVA_API_KEY',
  'NOVA_API_KEY_2',
  'NOVA_API_KEY_3',
  'NOVA_API_KEY_4',
  'NOVA_API_KEY_5',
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

/** A job with no request in flight and no activity for this long is dropped (safety net). */
const IDLE_RELEASE_MS = 3 * 60_000;
/** Waiting requests re-check their slot at least this often. */
const WAIT_POLL_MS = 1_000;

function createFairShareKeyPool(envNames: readonly string[]) {
  const keyStates = new Map<string, KeyState>();
  const jobStates = new Map<JobToken, JobState>();
  let waiters: Array<() => void> = [];

  function keyState(name: string): KeyState {
    let s = keyStates.get(name);
    if (!s) {
      s = { inFlight: 0, jobs: new Set(), parkedUntil: 0, parkedReason: '' };
      keyStates.set(name, s);
    }
    return s;
  }

  function keySlotNumber(name: string): number {
    return envNames.indexOf(name) + 1;
  }

  function getConfiguredKeyNames(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const name of envNames) {
      const value = (process.env[name] || '').trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push(name);
    }
    return out;
  }

  function getFirstApiKey(): string {
    const name = getConfiguredKeyNames()[0];
    return name ? (process.env[name] || '').trim() : '';
  }

  function getAllApiKeys(): string[] {
    return getConfiguredKeyNames().map((n) => (process.env[n] || '').trim());
  }

  function isParked(name: string, now: number): boolean {
    return keyState(name).parkedUntil > now;
  }

  function usableKeyNames(now = Date.now()): string[] {
    const configured = getConfiguredKeyNames();
    const healthy = configured.filter((n) => !isParked(n, now));
    return healthy.length > 0 ? healthy : configured;
  }

  function hasHealthyKey(): boolean {
    const now = Date.now();
    return getConfiguredKeyNames().some((n) => !isParked(n, now));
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

    for (const [job, st] of jobStates) {
      if (st.inFlight === 0 && now - st.lastActiveAt > IDLE_RELEASE_MS) {
        detach(job, st);
        jobStates.delete(job);
      }
    }

    const usable = usableKeyNames(now);
    const usableSet = new Set(usable);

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

  async function withKeyLease<T>(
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
      if (!st.keyName) break;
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

  function releaseJob(job: JobToken): void {
    const st = jobStates.get(job);
    if (!st) return;
    detach(job, st);
    jobStates.delete(job);
    rebalance();
  }

  function parkKey(name: string, ms: number, reason: string): void {
    if (!name) return;
    const s = keyState(name);
    s.parkedUntil = Math.max(s.parkedUntil, Date.now() + Math.max(0, ms));
    s.parkedReason = reason;
    rebalance();
  }

  function getPoolStatus(capacity: number): KiraKeyPoolSlotStatus[] {
    const cap = Math.max(1, Math.floor(Number(capacity)) || 1);
    const now = Date.now();
    const configured = new Set(getConfiguredKeyNames());
    return envNames.map((name, idx) => {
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

  function resetForTests(): void {
    keyStates.clear();
    jobStates.clear();
    notifyAll();
  }

  return {
    keySlotNumber,
    getConfiguredKeyNames,
    getFirstApiKey,
    getAllApiKeys,
    hasHealthyKey,
    withKeyLease,
    releaseJob,
    parkKey,
    getPoolStatus,
    resetForTests,
  };
}

const kiraPool = createFairShareKeyPool(KIRA_KEY_ENV_NAMES);
const novaPool = createFairShareKeyPool(NOVA_KEY_ENV_NAMES);

export const kiraKeySlotNumber = kiraPool.keySlotNumber;
export const getConfiguredKiraKeyNames = kiraPool.getConfiguredKeyNames;
export const getFirstKiraApiKey = kiraPool.getFirstApiKey;
export const getAllKiraApiKeys = kiraPool.getAllApiKeys;
export const hasHealthyKiraKey = kiraPool.hasHealthyKey;
export const withKiraKeyLease = kiraPool.withKeyLease;
export const releaseKiraJob = kiraPool.releaseJob;
export const parkKiraKey = kiraPool.parkKey;
export const getKiraKeyPoolStatus = kiraPool.getPoolStatus;
export const __resetKiraKeyPoolForTests = kiraPool.resetForTests;

export const novaKeySlotNumber = novaPool.keySlotNumber;
export const getConfiguredNovaKeyNames = novaPool.getConfiguredKeyNames;
export const getFirstNovaApiKey = novaPool.getFirstApiKey;
export const getAllNovaApiKeys = novaPool.getAllApiKeys;
export const hasHealthyNovaKey = novaPool.hasHealthyKey;
export const withNovaKeyLease = novaPool.withKeyLease;
export const releaseNovaJob = novaPool.releaseJob;
export const parkNovaKey = novaPool.parkKey;
export const getNovaKeyPoolStatus = novaPool.getPoolStatus;
export const __resetNovaKeyPoolForTests = novaPool.resetForTests;
