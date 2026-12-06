import { apiRequest } from './api.ts';

const SOUND_PREF_KEY = 'p2p_notif_sound';
const PUSH_ENDPOINT_KEY = 'p2p_push_endpoint';
let sharedAudioCtx: AudioContext | null = null;
let pushSubscribeInFlight: Promise<{ ok: boolean; reason?: string }> | null = null;

export function isNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isAppleMobileNonStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isAppleTouch = /iPad|iPhone|iPod/i.test(ua);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as { standalone?: boolean }).standalone === true;
  return isAppleTouch && !standalone;
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isNotificationSupported()) return 'unsupported';
  return window.Notification.permission;
}

export async function requestNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (!isNotificationSupported()) return 'unsupported';
  try {
    return await window.Notification.requestPermission();
  } catch {
    return getNotificationPermission();
  }
}

export function isNotificationSoundEnabled(): boolean {
  try {
    const val = localStorage.getItem(SOUND_PREF_KEY);
    return val !== 'false';
  } catch {
    return true;
  }
}

export async function syncPushSoundPreferenceToSw(enabled: boolean): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const cache = await caches.open('p2p-push-prefs');
    await cache.put(
      '/p2p-push-prefs',
      new Response(JSON.stringify({ soundEnabled: enabled }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
  } catch {
    // Non-fatal
  }
}

export function setNotificationSoundEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  void syncPushSoundPreferenceToSw(enabled);
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function getActiveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing?.active) return existing;
    const ready = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<ServiceWorkerRegistration | null>((resolve) =>
        window.setTimeout(() => resolve(existing ?? null), 4000)
      ),
    ]);
    return ready || existing || null;
  } catch {
    return null;
  }
}

export async function ensureWebPushSubscribed(options?: {
  interactive?: boolean;
}): Promise<{ ok: boolean; reason?: string }> {
  if (typeof window === 'undefined') return { ok: false, reason: 'unavailable' };

  if (!isNotificationSupported()) {
    return {
      ok: false,
      reason: isAppleMobileNonStandalone() ? 'ios-add-to-home' : 'unsupported',
    };
  }

  let perm = getNotificationPermission();
  if (options?.interactive && perm === 'default') {
    perm = await requestNotificationPermission();
  }
  if (perm !== 'granted') {
    return { ok: false, reason: perm };
  }

  if (!isWebPushSupported()) {
    return { ok: false, reason: 'push-unsupported' };
  }

  if (pushSubscribeInFlight) return pushSubscribeInFlight;

  pushSubscribeInFlight = (async () => {
    try {
      void syncPushSoundPreferenceToSw(isNotificationSoundEnabled());
      const reg = await getActiveServiceWorkerRegistration();
      if (!reg || !reg.pushManager) {
        return { ok: false, reason: 'sw-unavailable' };
      }

      const vapidRes = await apiRequest<{ publicKey: string }>('/push/vapid-public-key');
      const publicKey = (vapidRes.publicKey || '').trim();
      if (!publicKey) {
        return { ok: false, reason: 'missing-vapid-key' };
      }

      const targetAppKey = urlBase64ToUint8Array(publicKey);
      let sub = await reg.pushManager.getSubscription();
      if (sub?.options?.applicationServerKey) {
        const existingKey = new Uint8Array(sub.options.applicationServerKey);
        if (!uint8ArraysEqual(existingKey, targetAppKey)) {
          await sub.unsubscribe().catch(() => false);
          sub = null;
        }
      }

      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: targetAppKey,
        });
      }

      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        return { ok: false, reason: 'invalid-subscription' };
      }

      await apiRequest('/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: {
            p256dh: json.keys.p256dh,
            auth: json.keys.auth,
          },
        }),
      });

      try {
        localStorage.setItem(PUSH_ENDPOINT_KEY, json.endpoint);
      } catch {
        // Ignore
      }

      return { ok: true };
    } catch {
      return { ok: false, reason: 'subscribe-failed' };
    } finally {
      pushSubscribeInFlight = null;
    }
  })();

  return pushSubscribeInFlight;
}

export async function unsubscribeWebPush(): Promise<string | null> {
  let endpoint: string | null = null;
  try {
    endpoint = localStorage.getItem(PUSH_ENDPOINT_KEY);
  } catch {
    endpoint = null;
  }

  try {
    const reg = await getActiveServiceWorkerRegistration();
    if (reg?.pushManager) {
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        endpoint = sub.endpoint || endpoint;
        if (endpoint) {
          await apiRequest('/push/unsubscribe', {
            method: 'POST',
            body: JSON.stringify({ endpoint }),
          }).catch(() => {});
        }
        await sub.unsubscribe().catch(() => {});
      }
    } else if (endpoint) {
      await apiRequest('/push/unsubscribe', {
        method: 'POST',
        body: JSON.stringify({ endpoint }),
      }).catch(() => {});
    }
  } catch {
    // Non-fatal
  }

  try {
    localStorage.removeItem(PUSH_ENDPOINT_KEY);
  } catch {
    // Ignore
  }
  return endpoint;
}

export async function closeNotificationsByTag(tag: string): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || typeof reg.getNotifications !== 'function') return;
    const list = await reg.getNotifications({ tag });
    for (const n of list) {
      n.close();
    }
  } catch {
    // Ignore
  }
}

export function playIncomingMessageTone(): void {
  if (typeof window === 'undefined') return;
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;

    if (!sharedAudioCtx) {
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }

    const now = sharedAudioCtx.currentTime;
    const notes = [659.25, 880]; // E5 -> A5 gentle two-note chime
    notes.forEach((freq, idx) => {
      if (!sharedAudioCtx) return;
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);

      gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.085 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.16);

      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);

      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.17);
    });
  } catch {
    // Browser autoplay policy may block audio until user gesture
  }
}

export async function showIncomingBrowserNotification(options: {
  title: string;
  body: string;
  tag: string;
  icon?: string;
  requireInteraction?: boolean;
  vibrate?: number[];
  actions?: Array<{ action: string; title: string }>;
  data?: Record<string, unknown>;
  onClick?: () => void;
}): Promise<void> {
  if (!isNotificationSupported() || getNotificationPermission() !== 'granted') return;

  const cleanTitle = options.title.trim() || 'p2p chats';
  const cleanBody = options.body.trim().slice(0, 140) || 'New encrypted message';
  const iconUrl =
    typeof options.icon === 'string' && options.icon.trim().startsWith('/')
      ? options.icon.trim()
      : '/pwa-192x192.png';
  const soundEnabled = isNotificationSoundEnabled();

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(cleanTitle, {
          body: cleanBody,
          tag: options.tag,
          icon: iconUrl,
          badge: '/pwa-192x192.png',
          renotify: true,
          silent: !soundEnabled,
          requireInteraction: Boolean(options.requireInteraction),
          ...(soundEnabled && options.vibrate ? { vibrate: options.vibrate } : {}),
          ...(Array.isArray(options.actions) && options.actions.length > 0
            ? { actions: options.actions }
            : {}),
          data: options.data,
        } as NotificationOptions);
        return;
      }
    }
  } catch {
    // Fallback to Window Notification below
  }

  try {
    const notif = new window.Notification(cleanTitle, {
      body: cleanBody,
      tag: options.tag,
      icon: iconUrl,
      silent: !soundEnabled,
    });
    notif.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore focus restriction
      }
      options.onClick?.();
      notif.close();
    };
  } catch {
    // Ignore browser notification constraints
  }
}

let incomingRingTimer: number | null = null;
let incomingRingBurstTimer: number | null = null;
let outgoingRingTimer: number | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function suspendNotificationAudio(): void {
  if (!sharedAudioCtx) return;
  try {
    if (sharedAudioCtx.state === 'running') {
      void sharedAudioCtx.suspend().catch(() => {});
    }
  } catch {
    // Ignore audio context suspend errors
  }
}

function playTonePulse(freqA: number, freqB: number, durationSec: number, volume = 0.055): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.03);
    gain.gain.setValueAtTime(volume, now + Math.max(0.05, durationSec - 0.05));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    gain.connect(ctx.destination);

    [freqA, freqB].forEach((freq) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + durationSec + 0.02);
    });
  } catch {
    // Ignore autoplay restrictions
  }
}

export function stopIncomingRingtone(): void {
  if (incomingRingTimer !== null) {
    window.clearInterval(incomingRingTimer);
    incomingRingTimer = null;
  }
  if (incomingRingBurstTimer !== null) {
    window.clearTimeout(incomingRingBurstTimer);
    incomingRingBurstTimer = null;
  }
  suspendNotificationAudio();
}

export function startIncomingRingtone(): void {
  if (typeof window === 'undefined') return;
  stopIncomingRingtone();
  stopOutgoingRingback();
  const playBurst = () => {
    playTonePulse(659.25, 830.61, 0.35, 0.06);
    if (incomingRingBurstTimer !== null) {
      window.clearTimeout(incomingRingBurstTimer);
    }
    incomingRingBurstTimer = window.setTimeout(() => {
      incomingRingBurstTimer = null;
      if (incomingRingTimer !== null) {
        playTonePulse(659.25, 830.61, 0.35, 0.06);
      }
    }, 450);
  };
  playBurst();
  incomingRingTimer = window.setInterval(playBurst, 2600);
}

export function stopOutgoingRingback(): void {
  if (outgoingRingTimer !== null) {
    window.clearInterval(outgoingRingTimer);
    outgoingRingTimer = null;
  }
  suspendNotificationAudio();
}

export function startOutgoingRingback(): void {
  if (typeof window === 'undefined') return;
  stopOutgoingRingback();
  stopIncomingRingtone();
  const playPulse = () => {
    playTonePulse(440, 480, 0.9, 0.035);
  };
  playPulse();
  outgoingRingTimer = window.setInterval(playPulse, 3200);
}
