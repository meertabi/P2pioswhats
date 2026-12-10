import { readShellCache } from './shellCache.ts';
import type { PeerUser } from '../types/index.ts';

export interface IncomingCallIntent {
  callId: string | null;
  callAction: string | null;
  conversationId: string | null;
  callerName: string | null;
  callerUsername: string | null;
  callerAvatarUrl: string | null;
  url?: string | null;
  capturedAt: number;
}

const STORAGE_KEY = 'p2p_pending_call_intent';
const CALL_INTENT_QUERY_KEYS = [
  'callId',
  'callAction',
  'callerName',
  'callerUsername',
  'callerAvatar',
];

function extractConversationIdFromPathname(pathname: string): string | null {
  if (!pathname.startsWith('/chats/')) return null;
  const rest = pathname.slice('/chats/'.length).split('/')[0]?.trim() || '';
  return rest || null;
}

export function parseCallIntentFromUrl(rawUrl: string): IncomingCallIntent | null {
  if (typeof window === 'undefined' || !rawUrl) return null;
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const params = parsed.searchParams;
    const callId = params.get('callId')?.trim() || null;
    const callAction = params.get('callAction')?.trim() || null;
    if (!callId && !callAction) return null;

    const rawAvatar = params.get('callerAvatar')?.trim() || null;
    return {
      callId,
      callAction,
      conversationId: extractConversationIdFromPathname(parsed.pathname),
      callerName: params.get('callerName')?.trim() || null,
      callerUsername: params.get('callerUsername')?.trim() || null,
      callerAvatarUrl: rawAvatar && rawAvatar.startsWith('/') ? rawAvatar : null,
      url: `${parsed.pathname}${parsed.search}`,
      capturedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

export function stripCallParamsFromUrl(rawUrl: string): string {
  if (typeof window === 'undefined' || !rawUrl) return rawUrl || '/chats';
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    for (const key of CALL_INTENT_QUERY_KEYS) {
      parsed.searchParams.delete(key);
    }
    const qs = parsed.searchParams.toString();
    return qs ? `${parsed.pathname}?${qs}` : parsed.pathname;
  } catch {
    return rawUrl;
  }
}

export function saveStoredCallIntent(intent: IncomingCallIntent): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(intent));
  } catch {
    // Ignore storage restrictions
  }
}

export function clearStoredCallIntent(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function resolveInitialCallIntent(): IncomingCallIntent | null {
  if (typeof window === 'undefined') return null;
  try {
    if (localStorage.getItem('p2p_explicit_logout') === '1') {
      return null;
    }
  } catch {
    // Ignore
  }

  const fromUrl = parseCallIntentFromUrl(`${window.location.pathname}${window.location.search}`);
  if (fromUrl) {
    saveStoredCallIntent(fromUrl);
    return fromUrl;
  }

  try {
    const savedRaw = sessionStorage.getItem(STORAGE_KEY);
    if (!savedRaw) return null;
    const parsed = JSON.parse(savedRaw) as Partial<IncomingCallIntent>;
    if (
      parsed &&
      typeof parsed.capturedAt === 'number' &&
      Date.now() - parsed.capturedAt < 60000 &&
      (parsed.callId || parsed.callAction)
    ) {
      return {
        callId: parsed.callId || null,
        callAction: parsed.callAction || null,
        conversationId: parsed.conversationId || null,
        callerName: parsed.callerName || null,
        callerUsername: parsed.callerUsername || null,
        callerAvatarUrl: parsed.callerAvatarUrl || null,
        url: parsed.url || null,
        capturedAt: parsed.capturedAt,
      };
    }
    clearStoredCallIntent();
  } catch {
    // Ignore
  }
  return null;
}

export function dispatchIncomingCallIntent(intent: IncomingCallIntent): void {
  if (typeof window === 'undefined') return;
  saveStoredCallIntent(intent);
  window.dispatchEvent(new CustomEvent<IncomingCallIntent>('p2p:call-intent', { detail: intent }));
}

export function resolvePeerForCallIntent(intent: IncomingCallIntent): PeerUser {
  if (intent.conversationId) {
    const cached = readShellCache();
    const convMatch = cached?.conversations?.find((c) => c.id === intent.conversationId);
    if (convMatch?.peer) {
      return {
        ...convMatch.peer,
        displayName: convMatch.peer.displayName || intent.callerName || 'Voice call',
        username: convMatch.peer.username || intent.callerUsername || '',
        avatarUrl: convMatch.peer.avatarUrl || intent.callerAvatarUrl || null,
      };
    }
  }

  return {
    id: 'pending',
    username: intent.callerUsername || '',
    displayName: intent.callerName || 'Incoming voice call',
    userCode: '',
    bio: '',
    avatarUrl: intent.callerAvatarUrl || null,
    accountStatus: 'active',
    isPrivate: false,
    verificationBadge: 'none',
    isOnline: true,
    lastSeenAt: null,
    createdAt: new Date().toISOString(),
    firebaseUid: null,
  };
}
