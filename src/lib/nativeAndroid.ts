import { getAuthToken } from './api.ts';
import { handleNativeBack } from './navigation.ts';

export interface P2PNativeBridge {
  isNativeApp?: () => string;
  getFcmToken?: () => string | null | undefined;
  getVersion?: () => string | null | undefined;
  unregisterPush?: () => void;
  setCallAudioMode?: (active: boolean) => void;
  setSpeaker?: (on: boolean) => void;
  shouldAutoSpeaker?: () => boolean;
  micCheck?: () => string;
  requestPersistentStorage?: () => void;
  exitApp?: () => void;
}

export interface NativeAndroidEventDetail {
  type?: string;
  action?: string;
  event?: string;
  url?: string;
}

export interface NativeAndroidBridgeOptions {
  onForeground?: () => void;
  onOpenUrl?: (url: string) => void;
}

declare global {
  interface Window {
    P2PNative?: P2PNativeBridge;
  }
}

export function isNativeAndroid(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.P2PNative?.isNativeApp?.() === 'true';
  } catch {
    return false;
  }
}

function buildPushHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  try {
    const authToken = getAuthToken();
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
  } catch {
    // Ignore
  }
  return headers;
}

export async function nativeRegisterPush(): Promise<boolean> {
  if (typeof window === 'undefined' || !isNativeAndroid()) return false;

  let fcmToken = '';
  let appVersion: string | undefined;
  try {
    const rawToken = window.P2PNative?.getFcmToken?.();
    if (typeof rawToken === 'string') {
      fcmToken = rawToken.trim();
    }
    const rawVersion = window.P2PNative?.getVersion?.();
    if (typeof rawVersion === 'string' && rawVersion.trim()) {
      appVersion = rawVersion.trim();
    }
  } catch {
    return false;
  }

  if (!fcmToken) {
    return false;
  }

  try {
    const res = await fetch('/api/push/fcm/register', {
      method: 'POST',
      credentials: 'include',
      headers: buildPushHeaders(),
      body: JSON.stringify({
        fcmToken,
        packageName: 'com.p2pchats.app',
        platform: 'android',
        appVersion,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function nativeUnregisterPush(): Promise<void> {
  if (typeof window === 'undefined' || !isNativeAndroid()) return;

  let fcmToken = '';
  try {
    const rawToken = window.P2PNative?.getFcmToken?.();
    if (typeof rawToken === 'string') {
      fcmToken = rawToken.trim();
    }
  } catch {
    // Ignore
  }

  try {
    await fetch('/api/push/fcm/unregister', {
      method: 'POST',
      credentials: 'include',
      headers: buildPushHeaders(),
      body: JSON.stringify({ fcmToken }),
    });
  } catch {
    // Ignore network errors on unregister
  }

  try {
    window.P2PNative?.unregisterPush?.();
  } catch {
    // Ignore native bridge error
  }
}

export function initNativeAndroidBridge({
  onForeground,
  onOpenUrl,
}: NativeAndroidBridgeOptions = {}): () => void {
  if (typeof window === 'undefined' || !isNativeAndroid()) {
    return () => {};
  }

  const handleNativeEvent = (event: Event) => {
    const customEvent = event as CustomEvent<NativeAndroidEventDetail | string | undefined>;
    const rawDetail = customEvent.detail;
    const detail: NativeAndroidEventDetail =
      typeof rawDetail === 'string' ? { type: rawDetail } : rawDetail || {};
    const eventType = detail.type ?? detail.action ?? detail.event;

    switch (eventType) {
      case 'ready':
        void nativeRegisterPush();
        break;
      case 'foreground':
        onForeground?.();
        break;
      case 'navigate':
      case 'push':
        if (typeof detail.url === 'string' && detail.url.trim()) {
          onOpenUrl?.(detail.url.trim());
        }
        break;
      case 'back':
        handleNativeBack(
          typeof window.P2PNative?.exitApp === 'function'
            ? () => window.P2PNative?.exitApp?.()
            : undefined
        );
        break;
      default:
        break;
    }
  };

  window.addEventListener('p2p:native', handleNativeEvent);
  return () => {
    window.removeEventListener('p2p:native', handleNativeEvent);
  };
}
