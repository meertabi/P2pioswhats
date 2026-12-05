import { useEffect, useState } from 'react';

export type BuddyAnimationFrequency = 'low' | 'normal' | 'lively';

export interface BuddyPrefs {
  enabled: boolean;
  hidden: boolean;
  soundEnabled: boolean;
  animationFrequency: BuddyAnimationFrequency;
  petCount: number;
  xRatio: number;
  yRatio: number;
}

const STORAGE_KEY = 'p2p_buddy_chitanda_prefs_v1';

const DEFAULT_PREFS: BuddyPrefs = {
  enabled: true,
  hidden: false,
  soundEnabled: true,
  animationFrequency: 'normal',
  petCount: 0,
  xRatio: 0.85,
  yRatio: 0.82,
};

const listeners = new Set<(prefs: BuddyPrefs) => void>();

function clampRatio(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0.02, Math.min(0.98, n));
}

function sanitizeFrequency(val: unknown): BuddyAnimationFrequency {
  if (val === 'low' || val === 'normal' || val === 'lively') return val;
  return 'normal';
}

export function loadBuddyPrefs(): BuddyPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_PREFS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<BuddyPrefs>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_PREFS.enabled,
      hidden: typeof parsed.hidden === 'boolean' ? parsed.hidden : DEFAULT_PREFS.hidden,
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : DEFAULT_PREFS.soundEnabled,
      animationFrequency: sanitizeFrequency(parsed.animationFrequency),
      petCount:
        typeof parsed.petCount === 'number' && Number.isFinite(parsed.petCount) && parsed.petCount >= 0
          ? Math.floor(parsed.petCount)
          : DEFAULT_PREFS.petCount,
      xRatio: clampRatio(parsed.xRatio, DEFAULT_PREFS.xRatio),
      yRatio: clampRatio(parsed.yRatio, DEFAULT_PREFS.yRatio),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

let cachedPrefs: BuddyPrefs = loadBuddyPrefs();

function persistAndNotify(next: BuddyPrefs): void {
  cachedPrefs = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota/private mode errors
    }
  }
  listeners.forEach((cb) => cb(cachedPrefs));
}

export function setBuddyEnabled(enabled: boolean): void {
  persistAndNotify({
    ...cachedPrefs,
    enabled,
    hidden: enabled ? false : cachedPrefs.hidden,
  });
}

export function setBuddyHidden(hidden: boolean): void {
  persistAndNotify({
    ...cachedPrefs,
    hidden,
  });
}

export function setBuddySoundEnabled(soundEnabled: boolean): void {
  persistAndNotify({
    ...cachedPrefs,
    soundEnabled,
  });
}

export function setBuddyAnimationFrequency(animationFrequency: BuddyAnimationFrequency): void {
  persistAndNotify({
    ...cachedPrefs,
    animationFrequency,
  });
}

export function incrementBuddyPetCount(): number {
  const nextCount = (cachedPrefs.petCount || 0) + 1;
  persistAndNotify({
    ...cachedPrefs,
    petCount: nextCount,
  });
  return nextCount;
}

export function saveBuddyPositionRatio(xRatio: number, yRatio: number): void {
  persistAndNotify({
    ...cachedPrefs,
    xRatio: clampRatio(xRatio, cachedPrefs.xRatio),
    yRatio: clampRatio(yRatio, cachedPrefs.yRatio),
  });
}

export function useBuddyPrefs(): BuddyPrefs {
  const [prefs, setPrefs] = useState<BuddyPrefs>(() => cachedPrefs);

  useEffect(() => {
    setPrefs(cachedPrefs);
    const handler = (next: BuddyPrefs) => setPrefs(next);
    listeners.add(handler);
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        cachedPrefs = loadBuddyPrefs();
        setPrefs(cachedPrefs);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(handler);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return prefs;
}
