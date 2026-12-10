import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import type { Unsubscribe } from 'firebase/firestore';
import type {
  CallLogItem,
  CallSignalingMode,
  PeerUser,
} from '../types/index.ts';
import { useAuth } from './AuthContext.tsx';
import { useToast } from './ToastContext.tsx';
import { apiRequest, getAuthToken } from '../lib/api.ts';
import {
  closeNotificationsByTag,
  getNotificationPermission,
  isNotificationSoundEnabled,
  showIncomingBrowserNotification,
  startIncomingRingtone,
  startOutgoingRingback,
  stopIncomingRingtone,
  stopOutgoingRingback,
  suspendNotificationAudio,
} from '../lib/notifications.ts';
import { setBuddyAudioBlockedForCall, suspendBuddyAudio } from '../lib/buddySfx.ts';
import {
  clearStoredCallIntent,
  parseCallIntentFromUrl,
  resolveInitialCallIntent,
  resolvePeerForCallIntent,
  stripCallParamsFromUrl,
  type IncomingCallIntent,
} from '../lib/callIntent.ts';
import { isNativeAndroid } from '../lib/nativeAndroid.ts';
import { navigateTo } from '../lib/navigation.ts';
import type { FirestoreCallDoc } from '../lib/voiceCall.ts';
import { callLog, callError } from '../lib/callDebug.ts';

export type ActiveCallUiState =
  | 'idle'
  | 'initiating'
  | 'calling'
  | 'ringing'
  | 'incoming'
  | 'connecting'
  | 'active'
  | 'reconnecting';

export interface ActiveCallSession {
  callId: string;
  conversationId: string;
  direction: 'outgoing' | 'incoming';
  peer: PeerUser;
  state: ActiveCallUiState;
  signalingMode: CallSignalingMode;
  firestoreCallId: string | null;
  calleeFirebaseUid: string | null;
  callerFirebaseUid: string | null;
  relayMode: 'stun-only' | 'turn-metered';
  hasTurnRelay: boolean;
  muted: boolean;
  speakerEnabled: boolean;
  durationSeconds: number;
  answeredAtMs: number | null;
  provisional?: boolean;
}

interface CallContextValue {
  activeCall: ActiveCallSession | null;
  callMinimized: boolean;
  setCallMinimized: React.Dispatch<React.SetStateAction<boolean>>;
  callHistory: CallLogItem[];
  loadingHistory: boolean;
  missedCount: number;
  unseenMissedCount: number;
  firebaseUser: FirebaseUser | null;
  linkingGoogle: boolean;
  canUseFirestoreSignaling: boolean;
  speakerSupported: boolean;
  startVoiceCall: (conversationId: string, peer: PeerUser) => Promise<void>;
  acceptIncomingCall: (options?: { forceAutoAnswer?: boolean }) => Promise<void>;
  rejectIncomingCall: () => Promise<void>;
  endActiveCall: () => Promise<void>;
  toggleMute: () => void;
  toggleSpeaker: () => Promise<void>;
  refreshCallHistory: () => Promise<void>;
  clearAllCallHistory: () => Promise<void>;
  markCallsSeen: () => void;
  linkGoogleForCalls: () => Promise<boolean>;
  unlinkGoogleForCalls: () => Promise<void>;
  subscribeConversationCallsChanged: (fn: (conversationId: string) => void) => () => void;
}

const CallContext = createContext<CallContextValue>({
  activeCall: null,
  callMinimized: false,
  setCallMinimized: () => {},
  callHistory: [],
  loadingHistory: false,
  missedCount: 0,
  unseenMissedCount: 0,
  firebaseUser: null,
  linkingGoogle: false,
  canUseFirestoreSignaling: false,
  speakerSupported: false,
  startVoiceCall: async () => {},
  acceptIncomingCall: async () => {},
  rejectIncomingCall: async () => {},
  endActiveCall: async () => {},
  toggleMute: () => {},
  toggleSpeaker: async () => {},
  refreshCallHistory: async () => {},
  clearAllCallHistory: async () => {},
  markCallsSeen: () => {},
  linkGoogleForCalls: async () => false,
  unlinkGoogleForCalls: async () => {},
  subscribeConversationCallsChanged: () => () => {},
});

const RING_TIMEOUT_MS = 120000;
const CONNECTING_TIMEOUT_MS = 20000;
const EARLY_ICE_RESTART_MS = 9000;

function extractSdpString(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') return raw.trim() || null;
  if (typeof raw === 'object' && 'sdp' in raw) {
    const sdp = (raw as { sdp?: unknown }).sdp;
    return typeof sdp === 'string' && sdp.trim() ? sdp : null;
  }
  return null;
}

function normalizeOfferSdp(raw: unknown): RTCSessionDescriptionInit | null {
  const sdp = extractSdpString(raw);
  if (!sdp) return null;
  return { type: 'offer', sdp };
}

function readAutoSpeakerPref(): boolean {
  try {
    return typeof window !== 'undefined' && window.P2PNative?.shouldAutoSpeaker?.() === true;
  } catch {
    return false;
  }
}

function readSeenAt(userId?: string): string | null {
  if (!userId) return null;
  try {
    return localStorage.getItem(`p2p_calls_seen_at_${userId}`);
  } catch {
    return null;
  }
}

function readCachedCalls(userId?: string | null): { calls: CallLogItem[]; missedCount: number } {
  if (!userId || typeof window === 'undefined') return { calls: [], missedCount: 0 };
  try {
    const raw = localStorage.getItem(`p2p_calls_cache_v1:${userId}`);
    if (!raw) return { calls: [], missedCount: 0 };
    const parsed = JSON.parse(raw) as { calls?: CallLogItem[]; missedCount?: number };
    if (parsed && Array.isArray(parsed.calls)) {
      return {
        calls: parsed.calls,
        missedCount: typeof parsed.missedCount === 'number' ? parsed.missedCount : 0,
      };
    }
  } catch {
    // Ignore storage parse errors
  }
  return { calls: [], missedCount: 0 };
}

function writeCachedCalls(userId: string, calls: CallLogItem[], missedCount: number): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      `p2p_calls_cache_v1:${userId}`,
      JSON.stringify({ calls: calls.slice(0, 100), missedCount, updatedAt: Date.now() })
    );
  } catch {
    // Ignore storage quota
  }
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { user, initializing, platformStatus, refreshSession, sendWsEvent, subscribeWs, wsConnected } = useAuth();
  const { showToast } = useToast();

  const initialIntentRef = useRef<IncomingCallIntent | null>(null);
  if (initialIntentRef.current === null && typeof window !== 'undefined') {
    initialIntentRef.current = resolveInitialCallIntent();
  }

  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(() => {
    const init = initialIntentRef.current;
    if (!init || !init.callId) return null;
    const peer = resolvePeerForCallIntent(init);
    return {
      callId: init.callId,
      conversationId: init.conversationId || '',
      direction: 'incoming',
      peer,
      state: init.callAction === 'answer' ? 'connecting' : 'incoming',
      signalingMode: 'websocket',
      firestoreCallId: null,
      calleeFirebaseUid: user?.firebaseUid || null,
      callerFirebaseUid: peer.firebaseUid || null,
      relayMode: 'stun-only',
      hasTurnRelay: false,
      muted: false,
      speakerEnabled: readAutoSpeakerPref(),
      durationSeconds: 0,
      answeredAtMs: null,
      provisional: true,
    };
  });
  const [callMinimized, setCallMinimized] = useState(false);
  const [callHistory, setCallHistory] = useState<CallLogItem[]>(() => readCachedCalls(user?.id).calls);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [missedCount, setMissedCount] = useState<number>(() => readCachedCalls(user?.id).missedCount);
  const [callsSeenAt, setCallsSeenAt] = useState<string | null>(() => readSeenAt(user?.id));
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [linkingGoogle, setLinkingGoogle] = useState(false);

  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pendingIceByCallRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const syncedCandidatesRef = useRef<Map<string, Set<string>>>(new Map());
  const remoteDescSetRef = useRef(false);
  const pendingIncomingOfferRef = useRef<{ callId: string; offer: RTCSessionDescriptionInit } | null>(null);
  const ringTimeoutRef = useRef<number | null>(null);
  const answerPollTimerRef = useRef<number | null>(null);
  const icePollTimerRef = useRef<number | null>(null);
  const incomingStatusPollRef = useRef<number | null>(null);
  const durationTimerRef = useRef<number | null>(null);
  const disconnectGraceTimerRef = useRef<number | null>(null);
  const connectingTimeoutRef = useRef<number | null>(null);
  const earlyIceRestartTimerRef = useRef<number | null>(null);
  const rtpStatsTimerRef = useRef<number | null>(null);
  const rtpStatsCheckedRef = useRef(false);
  const iceRestartAttemptedRef = useRef(false);
  const firestoreCallUnsubRef = useRef<Unsubscribe | null>(null);
  const firestoreCandUnsubRef = useRef<Unsubscribe | null>(null);
  const firestoreHandledOfferIdsRef = useRef<Set<string>>(new Set());
  const convCallListenersRef = useRef<Set<(conversationId: string) => void>>(new Set());
  const endingCallPromiseRef = useRef<Promise<void> | null>(null);
  const acceptingCallIdRef = useRef<string | null>(null);
  const pendingAutoAcceptCallIdRef = useRef<string | null>(null);
  const pendingNotifIntentRef = useRef<IncomingCallIntent | null>(initialIntentRef.current);
  const queuedSyncIntentRef = useRef<{
    preferredCallId?: string | null;
    callAction?: string | null;
  } | null>(null);
  const preCallIceRef = useRef<RTCIceCandidateInit[]>([]);
  const outgoingIceBufferRef = useRef<{
    callId: string;
    timer: number | null;
    candidates: RTCIceCandidateInit[];
  } | null>(null);
  const calleeIceBufferRef = useRef<{
    callId: string;
    timer: number | null;
    candidates: RTCIceCandidateInit[];
  } | null>(null);
  const syncingActiveCallRef = useRef(false);
  const startedRingbackForCallRef = useRef<string | null>(null);

  const activeCallRef = useRef<ActiveCallSession | null>(null);
  activeCallRef.current = activeCall;
  const userRef = useRef(user);
  userRef.current = user;
  const firebaseUserRef = useRef<FirebaseUser | null>(firebaseUser);
  firebaseUserRef.current = firebaseUser;

  useEffect(() => {
    if (!activeCall || activeCall.state === 'incoming') {
      setCallMinimized(false);
    }
  }, [activeCall?.callId, activeCall?.state]);

  const notifyConvCallChanged = useCallback((conversationId: string) => {
    for (const fn of convCallListenersRef.current) {
      fn(conversationId);
    }
  }, []);

  const refreshCallHistory = useCallback(async () => {
    if (!userRef.current) return;
    setLoadingHistory(true);
    try {
      const res = await apiRequest<{ calls: CallLogItem[]; missedCount: number }>('/calls/history');
      const freshCalls = res.calls || [];
      const freshMissed = res.missedCount || 0;
      setCallHistory(freshCalls);
      setMissedCount(freshMissed);
      if (userRef.current?.id) {
        writeCachedCalls(userRef.current.id, freshCalls, freshMissed);
      }
    } catch {
      // Non-fatal: keep existing cached call history
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    setCallsSeenAt(readSeenAt(user?.id));
    if (!user?.id) {
      setCallHistory([]);
      setMissedCount(0);
      return;
    }
    const cached = readCachedCalls(user.id);
    if (cached.calls.length > 0) {
      setCallHistory(cached.calls);
      setMissedCount(cached.missedCount);
    }
    const timer = window.setTimeout(() => {
      void refreshCallHistory();
    }, 450);
    return () => window.clearTimeout(timer);
  }, [refreshCallHistory, user?.id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => {
      void refreshCallHistory();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [refreshCallHistory]);

  const clearAllCallHistory = useCallback(async () => {
    if (!userRef.current) return;
    const prevConvs = Array.from(new Set(callHistory.map((c) => c.conversationId)));
    await apiRequest<{ ok: boolean }>('/calls/history', { method: 'DELETE' });
    setCallHistory([]);
    setMissedCount(0);
    for (const convId of prevConvs) {
      notifyConvCallChanged(convId);
    }
    const now = new Date().toISOString();
    setCallsSeenAt(now);
    try {
      localStorage.setItem(`p2p_calls_seen_at_${userRef.current.id}`, now);
    } catch {
      // Ignore
    }
  }, [callHistory, notifyConvCallChanged]);

  const markCallsSeen = useCallback(() => {
    if (!userRef.current?.id) return;
    const now = new Date().toISOString();
    setCallsSeenAt(now);
    try {
      localStorage.setItem(`p2p_calls_seen_at_${userRef.current.id}`, now);
    } catch {
      // Ignore
    }
  }, []);

  const unseenMissedCount = useMemo(() => {
    const incomingMissed = callHistory.filter(
      (c) => c.direction === 'incoming' && c.status === 'missed'
    );
    if (!callsSeenAt) return incomingMissed.length;
    return incomingMissed.filter((c) => c.startedAt > callsSeenAt).length;
  }, [callHistory, callsSeenAt]);

  // Defer Firebase Auth listener until after initial render, and only when user has linked Firebase UID
  useEffect(() => {
    if (!user?.id || !user.firebaseUid) return;
    let active = true;
    let unsub: (() => void) | null = null;

    const timer = window.setTimeout(async () => {
      try {
        const [{ onAuthStateChanged }, { auth }] = await Promise.all([
          import('firebase/auth'),
          import('../lib/firebase.ts'),
        ]);
        if (!active) return;
        setFirebaseUser(auth.currentUser);
        unsub = onAuthStateChanged(auth, async (fbUser) => {
          setFirebaseUser(fbUser);
          if (fbUser && userRef.current && userRef.current.firebaseUid !== fbUser.uid) {
            try {
              const idToken = await fbUser.getIdToken();
              await apiRequest('/calls/firebase-link', {
                method: 'POST',
                body: JSON.stringify({ idToken }),
              });
              await refreshSession();
            } catch {
              // Non-fatal; user can still use authenticated WebSocket signaling
            }
          }
        });
      } catch {
        // Non-fatal
      }
    }, 900);

    return () => {
      active = false;
      window.clearTimeout(timer);
      if (unsub) unsub();
    };
  }, [refreshSession, user?.firebaseUid, user?.id]);

  // Also sync if user logs in after Firebase Auth was already active
  useEffect(() => {
    if (user && firebaseUser && user.firebaseUid !== firebaseUser.uid) {
      void firebaseUser
        .getIdToken()
        .then((idToken) =>
          apiRequest('/calls/firebase-link', {
            method: 'POST',
            body: JSON.stringify({ idToken }),
          })
        )
        .then(() => refreshSession())
        .catch(() => {});
    }
  }, [firebaseUser, refreshSession, user]);

  const linkGoogleForCalls = useCallback(async (): Promise<boolean> => {
    if (!userRef.current) return false;
    setLinkingGoogle(true);
    try {
      const [{ signInWithPopup }, { auth, googleAuthProvider }] = await Promise.all([
        import('firebase/auth'),
        import('../lib/firebase.ts'),
      ]);
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await cred.user.getIdToken();
      await apiRequest('/calls/firebase-link', {
        method: 'POST',
        body: JSON.stringify({ idToken }),
      });
      setFirebaseUser(cred.user);
      await refreshSession();
      showToast('Google account linked for Firestore real-time call signaling.', 'success');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to link Google account.';
      if (!msg.includes('popup-closed-by-user')) {
        showToast(msg, 'error');
      }
      return false;
    } finally {
      setLinkingGoogle(false);
    }
  }, [refreshSession, showToast]);

  const unlinkGoogleForCalls = useCallback(async () => {
    setLinkingGoogle(true);
    try {
      await apiRequest('/calls/firebase-link', { method: 'DELETE' });
      const [{ signOut }, { auth }] = await Promise.all([
        import('firebase/auth'),
        import('../lib/firebase.ts'),
      ]);
      await signOut(auth).catch(() => {});
      setFirebaseUser(null);
      await refreshSession();
      showToast('Unlinked Google Firebase signaling from your account.', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to unlink.', 'error');
    } finally {
      setLinkingGoogle(false);
    }
  }, [refreshSession, showToast]);

  const clearTimersAndSignaling = useCallback(() => {
    stopIncomingRingtone();
    stopOutgoingRingback();
    startedRingbackForCallRef.current = null;
    if (ringTimeoutRef.current !== null) {
      window.clearTimeout(ringTimeoutRef.current);
      ringTimeoutRef.current = null;
    }
    if (answerPollTimerRef.current !== null) {
      window.clearInterval(answerPollTimerRef.current);
      answerPollTimerRef.current = null;
    }
    if (icePollTimerRef.current !== null) {
      window.clearInterval(icePollTimerRef.current);
      icePollTimerRef.current = null;
    }
    if (incomingStatusPollRef.current !== null) {
      window.clearInterval(incomingStatusPollRef.current);
      incomingStatusPollRef.current = null;
    }
    if (durationTimerRef.current !== null) {
      window.clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
    if (disconnectGraceTimerRef.current !== null) {
      window.clearTimeout(disconnectGraceTimerRef.current);
      disconnectGraceTimerRef.current = null;
    }
    if (firestoreCallUnsubRef.current) {
      firestoreCallUnsubRef.current();
      firestoreCallUnsubRef.current = null;
    }
    if (firestoreCandUnsubRef.current) {
      firestoreCandUnsubRef.current();
      firestoreCandUnsubRef.current = null;
    }
    if (connectingTimeoutRef.current !== null) {
      window.clearTimeout(connectingTimeoutRef.current);
      connectingTimeoutRef.current = null;
    }
    if (earlyIceRestartTimerRef.current !== null) {
      window.clearTimeout(earlyIceRestartTimerRef.current);
      earlyIceRestartTimerRef.current = null;
    }
    if (rtpStatsTimerRef.current !== null) {
      window.clearTimeout(rtpStatsTimerRef.current);
      rtpStatsTimerRef.current = null;
    }
    if (outgoingIceBufferRef.current) {
      if (outgoingIceBufferRef.current.timer !== null) {
        window.clearTimeout(outgoingIceBufferRef.current.timer);
      }
      outgoingIceBufferRef.current = null;
    }
    if (calleeIceBufferRef.current) {
      if (calleeIceBufferRef.current.timer !== null) {
        window.clearTimeout(calleeIceBufferRef.current.timer);
      }
      calleeIceBufferRef.current = null;
    }
    preCallIceRef.current = [];
  }, []);

  const setCallAudioMode = useCallback((active: boolean) => {
    try {
      window.P2PNative?.setCallAudioMode?.(active);
    } catch {}
  }, []);

  const ensureSendRecvAudioTransceivers = useCallback(
    async (pc: RTCPeerConnection, localAudioTrack?: MediaStreamTrack | null) => {
      try {
        const transceivers = pc.getTransceivers();
        let attachedTrack = false;
        for (const t of transceivers) {
          const isAudio =
            t.receiver?.track?.kind === 'audio' ||
            t.sender?.track?.kind === 'audio' ||
            (!t.receiver?.track && !t.sender?.track);
          if (!isAudio) continue;
          if (t.direction !== 'sendrecv') {
            t.direction = 'sendrecv';
          }
          if (localAudioTrack) {
            if (!t.sender.track || t.sender.track.id !== localAudioTrack.id) {
              await t.sender.replaceTrack(localAudioTrack).catch(() => {});
            }
            attachedTrack = true;
          }
        }
        if (localAudioTrack && !attachedTrack && localStreamRef.current) {
          pc.addTrack(localAudioTrack, localStreamRef.current);
        }
      } catch {
        // Ignore transceiver adjustment errors on older WebViews
      }
    },
    []
  );

  const scheduleRtpHealthCheck = useCallback(
    (pc: RTCPeerConnection, callId: string, role: 'caller' | 'callee') => {
      if (rtpStatsCheckedRef.current || rtpStatsTimerRef.current !== null) return;
      rtpStatsTimerRef.current = window.setTimeout(async () => {
        rtpStatsTimerRef.current = null;
        if (rtpStatsCheckedRef.current) return;
        const live = activeCallRef.current;
        if (!live || live.callId !== callId || live.state !== 'active' || pcRef.current !== pc) {
          return;
        }
        rtpStatsCheckedRef.current = true;
        try {
          if (!live.muted) {
            for (const s of pc.getSenders()) {
              if (s.track && s.track.kind === 'audio') {
                s.track.enabled = true;
                if (typeof s.getStats === 'function') {
                  const stats = await s.getStats();
                  let bytesSent = 0;
                  stats.forEach((rep) => {
                    if (rep.type === 'outbound-rtp' && typeof rep.bytesSent === 'number') {
                      bytesSent += rep.bytesSent;
                    }
                  });
                  if (bytesSent === 0) {
                    callError(role, 'Outbound audio bytesSent is 0 after 3s');
                    showToast(
                      "Your microphone isn't sending any audio. Please check the app's microphone permission.",
                      'error'
                    );
                  }
                }
              }
            }
          }
          for (const r of pc.getReceivers()) {
            if (r.track && r.track.kind === 'audio' && typeof r.getStats === 'function') {
              const stats = await r.getStats();
              let bytesReceived = 0;
              stats.forEach((rep) => {
                if (rep.type === 'inbound-rtp' && typeof rep.bytesReceived === 'number') {
                  bytesReceived += rep.bytesReceived;
                }
              });
              if (bytesReceived === 0) {
                callLog(role, 'Inbound audio bytesReceived is 0 after 3s (peer mic may be muted)');
              }
            }
          }
        } catch {
          // Ignore non-fatal stats read errors
        }
      }, 3000);
    },
    [showToast]
  );

  const cleanupCallResources = useCallback(() => {
    const closingCallId = activeCallRef.current?.callId;
    clearTimersAndSignaling();
    setCallAudioMode(false);
    setBuddyAudioBlockedForCall(false);
    acceptingCallIdRef.current = null;
    rtpStatsCheckedRef.current = false;
    iceRestartAttemptedRef.current = false;
    if (closingCallId && closingCallId !== 'pending') {
      pendingIceByCallRef.current.delete(closingCallId);
      syncedCandidatesRef.current.delete(closingCallId);
    } else {
      pendingIceByCallRef.current.clear();
      syncedCandidatesRef.current.clear();
    }
    pendingIncomingOfferRef.current = null;
    pendingAutoAcceptCallIdRef.current = null;
    remoteDescSetRef.current = false;

    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // Ignore
      }
      pcRef.current = null;
    }

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      localStreamRef.current = null;
    }

    if (remoteStreamRef.current) {
      for (const track of remoteStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      remoteStreamRef.current = null;
    }

    if (remoteAudioRef.current) {
      try {
        remoteAudioRef.current.pause();
      } catch {}
      remoteAudioRef.current.srcObject = null;
      remoteAudioRef.current.volume = 0.85;
    }

    if (closingCallId && closingCallId !== 'pending') {
      void closeNotificationsByTag(`p2p-call-${closingCallId}`);
    }

    setCallMinimized(false);
    activeCallRef.current = null;
    setActiveCall(null);
  }, [clearTimersAndSignaling, setCallAudioMode]);

  const cleanupRef = useRef(cleanupCallResources);
  cleanupRef.current = cleanupCallResources;

  // Cleanup when user signs out or provider unmounts
  useEffect(() => {
    if (!user && activeCallRef.current) {
      cleanupRef.current();
    }
  }, [user]);

  useEffect(() => {
    return () => {
      cleanupRef.current();
    };
  }, []);

  // Keep P2P Buddy audio completely off whenever any call session exists
  useEffect(() => {
    setBuddyAudioBlockedForCall(Boolean(activeCall));
  }, [activeCall]);

  // Active call heartbeat every 20s
  useEffect(() => {
    if (!activeCall || activeCall.state !== 'active' || !activeCall.callId || activeCall.callId === 'pending') {
      return;
    }
    const callId = activeCall.callId;
    callLog('caller', `Starting active call heartbeat loop for call ${callId}`);
    const timer = window.setInterval(() => {
      void fetch(`/api/calls/${encodeURIComponent(callId)}/heartbeat`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(getAuthToken() ? { Authorization: `Bearer ${getAuthToken()}` } : {}),
        },
      })
        .then((res) => {
          if (!res.ok) {
            callError('caller', `Heartbeat returned status ${res.status}`);
          } else {
            callLog('caller', `Heartbeat ack OK for call ${callId}`);
          }
        })
        .catch((err) => {
          callError('caller', 'Heartbeat fetch error', err);
        });
    }, 20000);

    return () => {
      window.clearInterval(timer);
    };
  }, [activeCall?.callId, activeCall?.state]);

  const startDurationTicker = useCallback((startMs: number) => {
    if (durationTimerRef.current !== null) {
      window.clearInterval(durationTimerRef.current);
    }
    durationTimerRef.current = window.setInterval(() => {
      setActiveCall((prev) => {
        if (!prev || prev.state === 'idle') return prev;
        const elapsed = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
        return { ...prev, durationSeconds: elapsed };
      });
    }, 1000);
  }, []);

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection, callId?: string) => {
    if (!remoteDescSetRef.current) return;
    const targetCallId = callId || activeCallRef.current?.callId;
    if (!targetCallId) return;
    const queue = pendingIceByCallRef.current.get(targetCallId);
    if (!queue || queue.length === 0) return;
    const queued = queue.splice(0);
    for (const cand of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // Ignore stale ICE candidate
      }
    }
  }, []);

  const handleRemoteIceCandidate = useCallback(
    async (cand: RTCIceCandidateInit, targetCallId?: string) => {
      const pc = pcRef.current;
      const callId = targetCallId || activeCallRef.current?.callId || '';
      if (!pc || !remoteDescSetRef.current || (targetCallId && activeCallRef.current?.callId !== targetCallId)) {
        if (callId) {
          const existing = pendingIceByCallRef.current.get(callId) || [];
          if (existing.length < 60) {
            existing.push(cand);
            pendingIceByCallRef.current.set(callId, existing);
          }
        }
        return;
      }
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // Ignore duplicate/late candidate
      }
    },
    []
  );

  const markCallEndedAndCleanup = useCallback(
    async (
      status: 'ended' | 'rejected' | 'missed' | 'busy' | 'failed',
      notifyPeerSignal?: 'hangup' | 'reject' | 'busy',
      toastText?: string
    ) => {
      const current = activeCallRef.current;
      if (!current) return;

      if (notifyPeerSignal) {
        sendWsEvent('call:signal', {
          callId: current.callId,
          conversationId: current.conversationId,
          targetUserId: current.peer.id,
          signalType: notifyPeerSignal,
          payload: {},
        });
      }

      if (current.signalingMode === 'firestore' && current.firestoreCallId && firebaseUserRef.current?.emailVerified) {
        const fsStatus = status === 'failed' ? 'ended' : status;
        void import('../lib/voiceCall.ts').then(({ finalizeFirestoreCallSession }) =>
          finalizeFirestoreCallSession(current.firestoreCallId!, fsStatus)
        );
      }

      const convId = current.conversationId;
      const callId = current.callId;
      cleanupCallResources();

      const patchPromise = (async () => {
        if (callId && callId !== 'pending') {
          try {
            await apiRequest(`/calls/${callId}`, {
              method: 'PATCH',
              body: JSON.stringify({ status }),
            });
          } catch {
            // Already transitioned or timed out
          }
        }
      })();
      endingCallPromiseRef.current = patchPromise;
      try {
        await patchPromise;
      } finally {
        if (endingCallPromiseRef.current === patchPromise) {
          endingCallPromiseRef.current = null;
        }
      }

      notifyConvCallChanged(convId);
      void refreshCallHistory();
      if (toastText) {
        showToast(toastText, status === 'failed' ? 'error' : 'info');
      }
    },
    [cleanupCallResources, notifyConvCallChanged, refreshCallHistory, sendWsEvent, showToast]
  );

  const createConfiguredPeerConnection = useCallback(
    (params: {
      callId: string;
      conversationId: string;
      peerId: string;
      iceServers: RTCIceServer[];
      signalingMode: CallSignalingMode;
      firestoreCallId: string | null;
      role: 'caller' | 'callee';
      myFirebaseUid: string | null;
      peerFirebaseUid: string | null;
    }) => {
      const pc = new RTCPeerConnection({
        iceServers: params.iceServers,
        iceCandidatePoolSize: 4,
      });

      const remoteStream = new MediaStream();
      remoteStreamRef.current = remoteStream;

      const resolveLiveCallId = () => {
        const liveId = activeCallRef.current?.callId;
        if (liveId && liveId !== 'pending') return liveId;
        return params.callId;
      };

      const resolveLiveSignaling = () => {
        const live = activeCallRef.current;
        return {
          mode: live?.signalingMode || params.signalingMode,
          fsId: live?.firestoreCallId ?? params.firestoreCallId,
          myFbUid: live?.callerFirebaseUid ?? params.myFirebaseUid,
          peerFbUid: live?.calleeFirebaseUid ?? params.peerFirebaseUid,
        };
      };

      const attemptIceRestart = (reason: string) => {
        if (iceRestartAttemptedRef.current || typeof pc.restartIce !== 'function') return false;
        const callId = resolveLiveCallId();
        if (!callId || callId === 'pending') return false;
        iceRestartAttemptedRef.current = true;
        callLog('conn', `ICE ${reason} - attempting pc.restartIce() once...`);
        try {
          pc.restartIce();
          if (params.role === 'caller') {
            for (const t of pc.getTransceivers()) {
              if (t.receiver?.track?.kind === 'audio' || t.sender?.track?.kind === 'audio') {
                if (t.direction !== 'sendrecv') t.direction = 'sendrecv';
              }
            }
            void pc
              .createOffer({ iceRestart: true })
              .then(async (restartOffer) => {
                if (pcRef.current !== pc || !activeCallRef.current || activeCallRef.current.callId !== callId) {
                  return;
                }
                await pc.setLocalDescription(restartOffer);
                void apiRequest(`/calls/${callId}/offer`, {
                  method: 'POST',
                  body: JSON.stringify({
                    offerSdp: { type: restartOffer.type, sdp: restartOffer.sdp },
                  }),
                }).catch(() => {});
                sendWsEvent('call:signal', {
                  callId,
                  conversationId: params.conversationId,
                  targetUserId: params.peerId,
                  signalType: 'offer',
                  payload: {
                    sdp: restartOffer.sdp,
                    type: restartOffer.type,
                    iceRestart: true,
                  },
                });
              })
              .catch((e) => callError('conn', 'ICE restart offer failed', e));
          }
          return true;
        } catch (e) {
          callError('conn', 'restartIce failed', e);
          return false;
        }
      };

      pc.ontrack = (event) => {
        if (event.track.kind !== 'audio') return;
        const isLocalEchoTrack = localStreamRef.current
          ?.getTracks()
          .some((localTrack) => localTrack.id === event.track.id);
        if (isLocalEchoTrack) return;

        callLog(params.role, 'Remote audio track received', event.track.id);
        event.track.enabled = true;

        const incomingStream = event.streams?.[0];
        let targetStream = remoteStreamRef.current || remoteStream;
        if (incomingStream) {
          targetStream = incomingStream;
          remoteStreamRef.current = incomingStream;
        } else if (!targetStream.getTracks().some((t) => t.id === event.track.id)) {
          targetStream.addTrack(event.track);
        }

        const audioEl = remoteAudioRef.current;
        if (audioEl) {
          if (audioEl.srcObject !== targetStream) {
            audioEl.srcObject = targetStream;
          }
          audioEl.muted = false;
          audioEl.volume = activeCallRef.current?.speakerEnabled ? 1.0 : 0.85;
          void audioEl.play().catch(() => {
            showToast('Tap anywhere to enable call audio', 'info');
            const retry = () => {
              void remoteAudioRef.current?.play().catch(() => {});
            };
            document.addEventListener('pointerdown', retry, { once: true, capture: true });
            document.addEventListener('touchstart', retry, { once: true, capture: true });
            document.addEventListener('keydown', retry, { once: true, capture: true });
          });
        }
      };

      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        const candJson = event.candidate.toJSON();
        const liveCallId = resolveLiveCallId();

        // Buffer early caller ICE candidates emitted before POST /calls returns a real callId
        if (params.role === 'caller' && (!liveCallId || liveCallId === 'pending')) {
          if (preCallIceRef.current.length < 30) {
            preCallIceRef.current.push(candJson);
          }
          return;
        }

        const sig = resolveLiveSignaling();
        if (sig.mode === 'firestore' && sig.fsId && sig.myFbUid && sig.peerFbUid) {
          void import('../lib/voiceCall.ts').then(({ addFirestoreIceCandidate }) =>
            addFirestoreIceCandidate({
              firestoreCallId: sig.fsId!,
              role: params.role,
              senderUid: sig.myFbUid!,
              recipientUid: sig.peerFbUid!,
              candidate: candJson,
            })
          );
        }

        sendWsEvent('call:signal', {
          callId: liveCallId,
          conversationId: params.conversationId,
          targetUserId: params.peerId,
          signalType: 'ice-candidate',
          payload: { candidate: candJson },
        });

        if (params.role === 'caller' && activeCallRef.current?.callId === liveCallId) {
          let buf = outgoingIceBufferRef.current;
          if (!buf || buf.callId !== liveCallId) {
            buf = { callId: liveCallId, timer: null, candidates: [] };
            outgoingIceBufferRef.current = buf;
          }
          if (buf.candidates.length < 24) {
            buf.candidates.push(candJson);
          }
          const flushCallerIce = () => {
            const currentBuf = outgoingIceBufferRef.current;
            if (!currentBuf || currentBuf.callId !== liveCallId) return;
            currentBuf.timer = null;
            const batch = currentBuf.candidates.splice(0, 24);
            if (batch.length === 0) return;
            void apiRequest(`/calls/${liveCallId}/offer`, {
              method: 'POST',
              body: JSON.stringify({ iceCandidates: batch }),
            }).catch(() => {});
          };
          if (buf.candidates.length >= 5) {
            if (buf.timer !== null) {
              window.clearTimeout(buf.timer);
              buf.timer = null;
            }
            flushCallerIce();
          } else if (buf.timer === null) {
            buf.timer = window.setTimeout(flushCallerIce, 300);
          }
        } else if (params.role === 'callee' && activeCallRef.current?.callId === liveCallId) {
          let buf = calleeIceBufferRef.current;
          if (!buf || buf.callId !== liveCallId) {
            buf = { callId: liveCallId, timer: null, candidates: [] };
            calleeIceBufferRef.current = buf;
          }
          if (buf.candidates.length < 24) {
            buf.candidates.push(candJson);
          }
          const flushCalleeIce = () => {
            const currentBuf = calleeIceBufferRef.current;
            if (!currentBuf || currentBuf.callId !== liveCallId) return;
            currentBuf.timer = null;
            const batch = currentBuf.candidates.splice(0, 24);
            if (batch.length === 0) return;
            void fetch(`/api/calls/${encodeURIComponent(liveCallId)}`, {
              method: 'PATCH',
              credentials: 'include',
              headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
                ...(getAuthToken() ? { Authorization: `Bearer ${getAuthToken()}` } : {}),
              },
              body: JSON.stringify({ calleeIceCandidates: batch }),
            }).catch(() => {});
          };
          if (buf.candidates.length >= 5) {
            if (buf.timer !== null) {
              window.clearTimeout(buf.timer);
              buf.timer = null;
            }
            flushCalleeIce();
          } else if (buf.timer === null) {
            buf.timer = window.setTimeout(flushCalleeIce, 300);
          }
        }
      };

      const handleConnUpdate = () => {
        const liveCallId = resolveLiveCallId();
        const current = activeCallRef.current;
        if (!current || current.callId !== liveCallId) return;
        const state = pc.connectionState;
        const iceState = pc.iceConnectionState;

        if (state === 'connecting' || iceState === 'checking') {
          if (earlyIceRestartTimerRef.current === null && params.role === 'caller') {
            earlyIceRestartTimerRef.current = window.setTimeout(() => {
              earlyIceRestartTimerRef.current = null;
              const live = activeCallRef.current;
              if (
                live &&
                live.callId === liveCallId &&
                (live.state === 'connecting' || live.state === 'ringing') &&
                pcRef.current === pc &&
                pc.iceConnectionState !== 'connected' &&
                pc.iceConnectionState !== 'completed'
              ) {
                attemptIceRestart('checking slow');
              }
            }, EARLY_ICE_RESTART_MS);
          }
          if (connectingTimeoutRef.current === null) {
            connectingTimeoutRef.current = window.setTimeout(() => {
              connectingTimeoutRef.current = null;
              const live = activeCallRef.current;
              if (
                live &&
                live.callId === liveCallId &&
                (live.state === 'connecting' || live.state === 'ringing')
              ) {
                callError('conn', `Call connecting timed out after ${CONNECTING_TIMEOUT_MS / 1000}s`);
                const toastMsg = !live.hasTurnRelay
                  ? "Couldn't connect the call. A TURN relay is required on mobile data."
                  : 'Network issue. Please try again.';
                void markCallEndedAndCleanup('failed', 'hangup', toastMsg);
              }
            }, CONNECTING_TIMEOUT_MS);
          }
        }

        if (state === 'connected' || iceState === 'connected' || iceState === 'completed') {
          callLog(params.role, `Connection established (state=${state}, ice=${iceState})`);
          if (earlyIceRestartTimerRef.current !== null) {
            window.clearTimeout(earlyIceRestartTimerRef.current);
            earlyIceRestartTimerRef.current = null;
          }
          if (connectingTimeoutRef.current !== null) {
            window.clearTimeout(connectingTimeoutRef.current);
            connectingTimeoutRef.current = null;
          }
          stopIncomingRingtone();
          stopOutgoingRingback();
          suspendNotificationAudio();
          suspendBuddyAudio();
          setCallAudioMode(true);
          if (disconnectGraceTimerRef.current !== null) {
            window.clearTimeout(disconnectGraceTimerRef.current);
            disconnectGraceTimerRef.current = null;
          }
          if (ringTimeoutRef.current !== null) {
            window.clearTimeout(ringTimeoutRef.current);
            ringTimeoutRef.current = null;
          }
          setActiveCall((prev) => {
            if (!prev || prev.callId !== liveCallId) return prev;
            const answeredAtMs = prev.answeredAtMs ?? Date.now();
            if (prev.answeredAtMs === null) {
              startDurationTicker(answeredAtMs);
            }
            const next = { ...prev, state: 'active' as const, answeredAtMs, provisional: false };
            activeCallRef.current = next;
            return next;
          });
          void remoteAudioRef.current?.play().catch(() => {});
          scheduleRtpHealthCheck(pc, liveCallId, params.role);
        } else if (state === 'disconnected' || iceState === 'disconnected') {
          setActiveCall((prev) =>
            prev && prev.callId === liveCallId && prev.state === 'active'
              ? { ...prev, state: 'reconnecting' }
              : prev
          );
          if (disconnectGraceTimerRef.current === null) {
            disconnectGraceTimerRef.current = window.setTimeout(() => {
              disconnectGraceTimerRef.current = null;
              if (
                activeCallRef.current?.callId === liveCallId &&
                (pc.connectionState === 'disconnected' ||
                  pc.connectionState === 'failed' ||
                  pc.iceConnectionState === 'disconnected' ||
                  pc.iceConnectionState === 'failed')
              ) {
                void markCallEndedAndCleanup('ended', 'hangup', 'Call disconnected.');
              }
            }, 10000);
          }
        } else if (state === 'failed' || iceState === 'failed') {
          if (earlyIceRestartTimerRef.current !== null) {
            window.clearTimeout(earlyIceRestartTimerRef.current);
            earlyIceRestartTimerRef.current = null;
          }
          if (connectingTimeoutRef.current !== null) {
            window.clearTimeout(connectingTimeoutRef.current);
            connectingTimeoutRef.current = null;
          }
          if (attemptIceRestart('failed')) {
            connectingTimeoutRef.current = window.setTimeout(() => {
              connectingTimeoutRef.current = null;
              const live = activeCallRef.current;
              if (live && live.callId === liveCallId && live.state !== 'active') {
                const toastMsg = !live.hasTurnRelay
                  ? "Couldn't connect the call. A TURN relay is required on mobile data."
                  : 'Network issue. Please try again.';
                void markCallEndedAndCleanup('failed', 'hangup', toastMsg);
              }
            }, 10000);
            return;
          }
          const toastMsg = !current.hasTurnRelay
            ? "Couldn't connect the call. A TURN relay is required on mobile data."
            : 'Voice connection failed. Check microphone or network firewall/TURN settings.';
          void markCallEndedAndCleanup('failed', 'hangup', toastMsg);
        }
      };

      pc.onconnectionstatechange = handleConnUpdate;
      pc.oniceconnectionstatechange = handleConnUpdate;
      pcRef.current = pc;
      return pc;
    },
    [
      markCallEndedAndCleanup,
      scheduleRtpHealthCheck,
      sendWsEvent,
      setCallAudioMode,
      showToast,
      startDurationTicker,
    ]
  );

  // Start outgoing 1-to-1 voice call
  const startVoiceCall = useCallback(
    async (conversationId: string, peer: PeerUser) => {
      const me = userRef.current;
      if (!me) return;
      if (platformStatus?.voiceCallsEnabled === false) {
        showToast('Voice calling is currently disabled by the administrator.', 'error');
        return;
      }
      if (endingCallPromiseRef.current) {
        await endingCallPromiseRef.current.catch(() => {});
      }
      if (activeCallRef.current) {
        showToast('You already have an active call.', 'info');
        return;
      }

      stopIncomingRingtone();
      stopOutgoingRingback();
      suspendNotificationAudio();
      suspendBuddyAudio();
      setCallAudioMode(true);

      const myFbUid =
        firebaseUserRef.current?.emailVerified && me.firebaseUid === firebaseUserRef.current.uid
          ? firebaseUserRef.current.uid
          : null;
      const useFirestore = Boolean(myFbUid && peer.firebaseUid && myFbUid !== peer.firebaseUid);
      const provisionalFsCallId = useFirestore ? crypto.randomUUID() : null;
      const provisionalSignalingMode: CallSignalingMode = useFirestore ? 'firestore' : 'websocket';
      const autoSpeaker = readAutoSpeakerPref();

      // Render outgoing Call UI immediately on tap (0ms latency)
      const initiatingSession: ActiveCallSession = {
        callId: 'pending',
        conversationId,
        direction: 'outgoing',
        peer,
        state: 'initiating',
        signalingMode: provisionalSignalingMode,
        firestoreCallId: provisionalFsCallId,
        calleeFirebaseUid: peer.firebaseUid || null,
        callerFirebaseUid: myFbUid,
        relayMode: 'stun-only',
        hasTurnRelay: false,
        muted: false,
        speakerEnabled: autoSpeaker,
        durationSeconds: 0,
        answeredAtMs: null,
      };
      activeCallRef.current = initiatingSession;
      setActiveCall(initiatingSession);

      const vc = await import('../lib/voiceCall.ts');
      let stream: MediaStream;
      let iceInfo: Awaited<ReturnType<typeof vc.fetchIceServers>>;
      try {
        [stream, iceInfo] = await Promise.all([vc.getUserAudioStream(), vc.fetchIceServers()]);
      } catch (err) {
        cleanupCallResources();
        const msg =
          err instanceof Error
            ? err.message
            : 'Microphone permission is required for voice calling.';
        showToast(msg, 'error');
        return;
      }

      if (!activeCallRef.current || activeCallRef.current.callId !== 'pending') {
        for (const t of stream.getTracks()) {
          try {
            t.stop();
          } catch {}
        }
        return;
      }

      localStreamRef.current = stream;
      activeCallRef.current = {
        ...activeCallRef.current,
        relayMode: iceInfo.relayMode,
        hasTurnRelay: iceInfo.hasTurnRelay,
      };
      setActiveCall((prev) =>
        prev && prev.callId === 'pending'
          ? { ...prev, relayMode: iceInfo.relayMode, hasTurnRelay: iceInfo.hasTurnRelay }
          : prev
      );

      try {
        // Prepare peer connection & SDP offer BEFORE POST /calls so offerSdp is atomically saved before push/WS
        const pc = createConfiguredPeerConnection({
          callId: 'pending',
          conversationId,
          peerId: peer.id,
          iceServers: iceInfo.iceServers,
          signalingMode: provisionalSignalingMode,
          firestoreCallId: provisionalFsCallId,
          role: 'caller',
          myFirebaseUid: myFbUid,
          peerFirebaseUid: peer.firebaseUid || null,
        });

        const audioTracks = stream.getAudioTracks();
        for (const track of audioTracks) {
          track.enabled = true;
          pc.addTrack(track, stream);
        }

        const callerSender = pc.getSenders().find((s) => s.track && s.track.kind === 'audio');
        if (!callerSender || !callerSender.track) {
          throw new Error('Microphone track could not be attached.');
        }
        callerSender.track.enabled = true;
        callerSender.track.onmute = () => {
          callLog('caller', 'OWN MIC TRACK MUTED');
        };
        callerSender.track.onunmute = () => callLog('caller', 'own mic unmuted');

        await ensureSendRecvAudioTransceivers(pc, callerSender.track);

        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: false,
        });
        await pc.setLocalDescription(offer);

        const earlyIce = preCallIceRef.current.splice(0, 30);

        const created = await apiRequest<{
          call: CallLogItem;
          calleeFirebaseUid: string | null;
          calleeOnline?: boolean;
        }>('/calls', {
          method: 'POST',
          body: JSON.stringify({
            conversationId,
            callType: 'audio',
            signalingMode: provisionalSignalingMode,
            firestoreCallId: provisionalFsCallId,
            offerSdp: { type: offer.type, sdp: offer.sdp },
            ...(earlyIce.length > 0 ? { iceCandidates: earlyIce } : {}),
          }),
        });

        // User may have cancelled while POST /calls was in flight
        if (!activeCallRef.current) {
          void apiRequest(`/calls/${created.call.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'missed' }),
          }).catch(() => {});
          cleanupCallResources();
          return;
        }

        const callRecord = created.call;
        const effectiveMode = callRecord.signalingMode;
        const effectiveFsId = callRecord.firestoreCallId;

        const nextSession: ActiveCallSession = {
          callId: callRecord.id,
          conversationId,
          direction: 'outgoing',
          peer,
          state: 'calling',
          signalingMode: effectiveMode,
          firestoreCallId: effectiveFsId,
          calleeFirebaseUid: created.calleeFirebaseUid || peer.firebaseUid || null,
          callerFirebaseUid: myFbUid,
          relayMode: iceInfo.relayMode,
          hasTurnRelay: iceInfo.hasTurnRelay,
          muted: false,
          speakerEnabled: autoSpeaker,
          durationSeconds: 0,
          answeredAtMs: null,
        };
        activeCallRef.current = nextSession;
        setActiveCall(nextSession);

        // Flush any ICE candidates gathered while POST /calls was in flight
        const queuedEarlyIce = preCallIceRef.current.splice(0, 30);
        if (queuedEarlyIce.length > 0) {
          void apiRequest(`/calls/${callRecord.id}/offer`, {
            method: 'POST',
            body: JSON.stringify({ iceCandidates: queuedEarlyIce }),
          }).catch(() => {});
          for (const cand of queuedEarlyIce) {
            sendWsEvent('call:signal', {
              callId: callRecord.id,
              conversationId,
              targetUserId: peer.id,
              signalType: 'ice-candidate',
              payload: { candidate: cand },
            });
          }
        }

        if (effectiveMode === 'firestore' && effectiveFsId && myFbUid && created.calleeFirebaseUid && offer.sdp) {
          try {
            await vc.createFirestoreCallSession({
              firestoreCallId: effectiveFsId,
              conversationId,
              callerUserId: me.id,
              calleeUserId: peer.id,
              callerUid: myFbUid,
              calleeUid: created.calleeFirebaseUid,
              offerSdp: offer.sdp,
            });

            firestoreCandUnsubRef.current = vc.subscribeFirestoreIceCandidates({
              firestoreCallId: effectiveFsId,
              fromRole: 'callee',
              recipientUid: myFbUid,
              onCandidate: (cand) => {
                void handleRemoteIceCandidate(cand, callRecord.id);
              },
            });

            firestoreCallUnsubRef.current = vc.subscribeFirestoreCallSession(
              effectiveFsId,
              async (docData) => {
                if (!docData) return;
                const curr = activeCallRef.current;
                if (!curr || curr.callId !== callRecord.id) return;

                if (docData.status === 'accepted' && docData.answerSdp && !remoteDescSetRef.current) {
                  stopOutgoingRingback();
                  if (ringTimeoutRef.current !== null) {
                    window.clearTimeout(ringTimeoutRef.current);
                    ringTimeoutRef.current = null;
                  }
                  const activePc = pcRef.current;
                  if (activePc) {
                    try {
                      await activePc.setRemoteDescription(
                        new RTCSessionDescription({ type: 'answer', sdp: docData.answerSdp })
                      );
                      remoteDescSetRef.current = true;
                      await flushPendingIce(activePc, callRecord.id);
                      setActiveCall((prev) =>
                        prev && prev.callId === callRecord.id
                          ? { ...prev, state: 'connecting' }
                          : prev
                      );
                    } catch {
                      // Ignore duplicate setRemoteDescription
                    }
                  }
                } else if (
                  docData.status === 'rejected' ||
                  docData.status === 'busy' ||
                  docData.status === 'ended' ||
                  docData.status === 'missed'
                ) {
                  cleanupCallResources();
                  notifyConvCallChanged(conversationId);
                  void refreshCallHistory();
                  showToast(
                    docData.status === 'rejected'
                      ? `@${peer.username} declined the call.`
                      : docData.status === 'busy'
                        ? `@${peer.username} is busy.`
                        : 'Call ended.',
                    'info'
                  );
                }
              }
            );
          } catch {
            // Fallback silently to WS offer relay if Firestore write fails
          }
        }

        // Send offer via WS as immediate / dual-path delivery
        sendWsEvent('call:signal', {
          callId: callRecord.id,
          conversationId,
          targetUserId: peer.id,
          signalType: 'offer',
          payload: {
            sdp: offer.sdp,
            type: offer.type,
            firestoreCallId: effectiveFsId,
          },
        });

        notifyConvCallChanged(conversationId);
        void refreshCallHistory();

        if (answerPollTimerRef.current !== null) {
          window.clearInterval(answerPollTimerRef.current);
          answerPollTimerRef.current = null;
        }
        answerPollTimerRef.current = window.setInterval(async () => {
          const curr = activeCallRef.current;
          if (!curr || curr.callId !== callRecord.id || curr.state === 'active') {
            if (answerPollTimerRef.current !== null) {
              window.clearInterval(answerPollTimerRef.current);
              answerPollTimerRef.current = null;
            }
            return;
          }
          try {
            const activeRes = await apiRequest<{
              call: CallLogItem | null;
              answerSdp?: RTCSessionDescriptionInit | { sdp?: string } | string | null;
              calleeIceCandidates?: RTCIceCandidateInit[];
              ringingAcked?: boolean;
            }>(`/calls/active?callId=${encodeURIComponent(callRecord.id)}`);
            if (activeRes.call && activeRes.call.id === callRecord.id) {
              if (
                activeRes.call.status === 'ringing' &&
                activeRes.ringingAcked &&
                activeCallRef.current?.callId === callRecord.id &&
                activeCallRef.current.state === 'calling'
              ) {
                activeCallRef.current = { ...activeCallRef.current, state: 'ringing' };
                setActiveCall((prev) =>
                  prev && prev.callId === callRecord.id && prev.state === 'calling'
                    ? { ...prev, state: 'ringing' }
                    : prev
                );
                if (startedRingbackForCallRef.current !== callRecord.id) {
                  startedRingbackForCallRef.current = callRecord.id;
                  if (isNotificationSoundEnabled()) {
                    startOutgoingRingback();
                  }
                }
              }
              if (activeRes.call.status === 'accepted' && activeRes.answerSdp && !remoteDescSetRef.current) {
                const sdp = extractSdpString(activeRes.answerSdp);
                if (sdp && !remoteDescSetRef.current) {
                  stopOutgoingRingback();
                  if (ringTimeoutRef.current !== null) {
                    window.clearTimeout(ringTimeoutRef.current);
                    ringTimeoutRef.current = null;
                  }
                  const activePc = pcRef.current;
                  if (activePc) {
                    await activePc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp }));
                    remoteDescSetRef.current = true;
                    await flushPendingIce(activePc, callRecord.id);
                    setActiveCall((prev) => {
                      if (!prev || prev.callId !== callRecord.id) return prev;
                      const next = { ...prev, state: 'connecting' as const };
                      activeCallRef.current = next;
                      return next;
                    });
                    if (connectingTimeoutRef.current === null) {
                      connectingTimeoutRef.current = window.setTimeout(() => {
                        connectingTimeoutRef.current = null;
                        const live = activeCallRef.current;
                        if (
                          live &&
                          live.callId === callRecord.id &&
                          (live.state === 'connecting' || live.state === 'ringing')
                        ) {
                          callError('conn', `Call connecting timed out after ${CONNECTING_TIMEOUT_MS / 1000}s`);
                          const toastMsg = !live.hasTurnRelay
                            ? "Couldn't connect the call. A TURN relay is required on mobile data."
                            : 'Network issue. Please try again.';
                          void markCallEndedAndCleanup('failed', 'hangup', toastMsg);
                        }
                      }, CONNECTING_TIMEOUT_MS);
                    }
                  }
                }
              }

              if (Array.isArray(activeRes.calleeIceCandidates)) {
                let seenSet = syncedCandidatesRef.current.get(callRecord.id);
                if (!seenSet) {
                  seenSet = new Set();
                  syncedCandidatesRef.current.set(callRecord.id, seenSet);
                }
                for (const cand of activeRes.calleeIceCandidates) {
                  const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
                  if (!seenSet.has(key)) {
                    seenSet.add(key);
                    void handleRemoteIceCandidate(cand, callRecord.id);
                  }
                }
              }

              if (['rejected', 'busy', 'ended', 'missed', 'failed'].includes(activeRes.call.status)) {
                cleanupCallResources();
                notifyConvCallChanged(conversationId);
                void refreshCallHistory();
              }
            }
          } catch {}
        }, 1200);

        ringTimeoutRef.current = window.setTimeout(() => {
          ringTimeoutRef.current = null;
          const curr = activeCallRef.current;
          if (
            curr &&
            curr.callId === callRecord.id &&
            (curr.state === 'ringing' || curr.state === 'calling')
          ) {
            void markCallEndedAndCleanup('missed', 'hangup', 'No answer.');
          }
        }, RING_TIMEOUT_MS);
      } catch (err) {
        cleanupCallResources();
        showToast(err instanceof Error ? err.message : 'Unable to start voice call.', 'error');
      }
    },
    [
      cleanupCallResources,
      createConfiguredPeerConnection,
      ensureSendRecvAudioTransceivers,
      flushPendingIce,
      handleRemoteIceCandidate,
      markCallEndedAndCleanup,
      notifyConvCallChanged,
      platformStatus?.voiceCallsEnabled,
      refreshCallHistory,
      sendWsEvent,
      setCallAudioMode,
      showToast,
    ]
  );

  // Accept incoming 1-to-1 voice call (runs mic, TURN, and /calls/active hydration in parallel)
  const acceptIncomingCall = useCallback(
    async (options?: { forceAutoAnswer?: boolean }) => {
      const current = activeCallRef.current;
      if (!current || current.direction !== 'incoming') return;
      const canAnswerNow =
        current.state === 'incoming' ||
        (options?.forceAutoAnswer && current.state === 'connecting' && !pcRef.current);
      if (!canAnswerNow) return;
      if (acceptingCallIdRef.current === current.callId) return;

      acceptingCallIdRef.current = current.callId;
      const prevState = current.state;
      activeCallRef.current = { ...current, state: 'connecting' };
      setCallMinimized(false);

      stopIncomingRingtone();
      suspendNotificationAudio();
      suspendBuddyAudio();
      void closeNotificationsByTag(`p2p-call-${current.callId}`);
      if (incomingStatusPollRef.current !== null) {
        window.clearInterval(incomingStatusPollRef.current);
        incomingStatusPollRef.current = null;
      }
      if (ringTimeoutRef.current !== null) {
        window.clearTimeout(ringTimeoutRef.current);
        ringTimeoutRef.current = null;
      }

      setCallAudioMode(true);
      setActiveCall((prev) =>
        prev && prev.callId === current.callId ? { ...prev, state: 'connecting' } : prev
      );

      const vc = await import('../lib/voiceCall.ts');
      const needsServerSync =
        current.provisional ||
        pendingIncomingOfferRef.current?.callId !== current.callId ||
        !pendingIncomingOfferRef.current?.offer?.sdp;

      const serverActivePromise = needsServerSync
        ? apiRequest<{
            call: CallLogItem | null;
            endedCallStatus?: string | null;
            peer?: PeerUser | null;
            offerSdp?: unknown;
            callerIceCandidates?: RTCIceCandidateInit[];
          }>(`/calls/active?callId=${encodeURIComponent(current.callId)}`).catch(() => null)
        : Promise.resolve(null);

      let stream: MediaStream;
      let iceInfo: Awaited<ReturnType<typeof vc.fetchIceServers>>;
      let activeRes: Awaited<typeof serverActivePromise>;
      try {
        [stream, iceInfo, activeRes] = await Promise.all([
          vc.getUserAudioStream(),
          vc.fetchIceServers(),
          serverActivePromise,
        ]);
      } catch (err) {
        acceptingCallIdRef.current = null;
        if (activeCallRef.current?.callId === current.callId) {
          const restored = { ...current, state: prevState };
          activeCallRef.current = restored;
          setActiveCall(restored);
        }
        setCallAudioMode(false);
        showToast(
          err instanceof Error
            ? err.message
            : 'Microphone permission is required to answer voice calls.',
          'error'
        );
        return;
      }

      if (!activeCallRef.current || activeCallRef.current.callId !== current.callId) {
        for (const t of stream.getTracks()) {
          try {
            t.stop();
          } catch {}
        }
        return;
      }

      if (activeRes) {
        if (!activeRes.call || activeRes.call.id !== current.callId) {
          for (const t of stream.getTracks()) {
            try {
              t.stop();
            } catch {}
          }
          cleanupCallResources();
          void refreshCallHistory();
          showToast('Incoming call ended or was missed.', 'info');
          return;
        }
        const normalizedOffer = normalizeOfferSdp(activeRes.offerSdp);
        if (normalizedOffer?.sdp) {
          pendingIncomingOfferRef.current = { callId: current.callId, offer: normalizedOffer };
        }
        if (Array.isArray(activeRes.callerIceCandidates)) {
          let seenSet = syncedCandidatesRef.current.get(current.callId);
          if (!seenSet) {
            seenSet = new Set();
            syncedCandidatesRef.current.set(current.callId, seenSet);
          }
          for (const cand of activeRes.callerIceCandidates) {
            const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
            if (!seenSet.has(key)) {
              seenSet.add(key);
              void handleRemoteIceCandidate(cand, current.callId);
            }
          }
        }
      }

      const resolvedCall = activeRes?.call;
      const resolvedPeer = activeRes?.peer || current.peer;
      const resolvedConvId = resolvedCall?.conversationId || current.conversationId;
      const resolvedSignalingMode = resolvedCall?.signalingMode || current.signalingMode;
      const resolvedFsId = resolvedCall?.firestoreCallId ?? current.firestoreCallId;
      const resolvedCallerFbUid = resolvedPeer?.firebaseUid || current.callerFirebaseUid || null;
      const me = userRef.current;
      const myFbUid =
        me && firebaseUserRef.current?.emailVerified && me.firebaseUid === firebaseUserRef.current.uid
          ? firebaseUserRef.current.uid
          : null;

      localStreamRef.current = stream;

      const updatedSession: ActiveCallSession = {
        ...(activeCallRef.current || current),
        conversationId: resolvedConvId,
        peer: resolvedPeer,
        state: 'connecting',
        signalingMode: resolvedSignalingMode,
        firestoreCallId: resolvedFsId,
        callerFirebaseUid: resolvedCallerFbUid,
        relayMode: iceInfo.relayMode,
        hasTurnRelay: iceInfo.hasTurnRelay,
        provisional: false,
      };
      activeCallRef.current = updatedSession;
      setActiveCall(updatedSession);

      try {
        const pc = createConfiguredPeerConnection({
          callId: current.callId,
          conversationId: resolvedConvId,
          peerId: resolvedPeer.id,
          iceServers: iceInfo.iceServers,
          signalingMode: resolvedSignalingMode,
          firestoreCallId: resolvedFsId,
          role: 'callee',
          myFirebaseUid: myFbUid,
          peerFirebaseUid: resolvedCallerFbUid,
        });

        for (const track of stream.getAudioTracks()) {
          track.enabled = true;
          pc.addTrack(track, stream);
        }

        const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'audio');
        if (!sender || !sender.track) {
          throw new Error('Microphone track could not be attached.');
        }
        sender.track.enabled = true;
        sender.track.onmute = () => {
          callLog('callee', 'OWN MIC TRACK MUTED');
          const trackRef = sender.track;
          window.setTimeout(() => {
            const live = activeCallRef.current;
            if (
              trackRef &&
              trackRef.muted &&
              live &&
              live.callId === current.callId &&
              !live.muted &&
              live.state === 'active'
            ) {
              showToast('Microphone is muted by the system - check permissions', 'error');
            }
          }, 1800);
        };
        sender.track.onunmute = () => callLog('callee', 'own mic unmuted');

        if (resolvedSignalingMode === 'firestore' && resolvedFsId && myFbUid) {
          firestoreCandUnsubRef.current = vc.subscribeFirestoreIceCandidates({
            firestoreCallId: resolvedFsId,
            fromRole: 'caller',
            recipientUid: myFbUid,
            onCandidate: (cand) => {
              void handleRemoteIceCandidate(cand, current.callId);
            },
          });
        }

        const waitForIncomingOffer = async (
          targetCallId: string,
          timeoutMs = 15000
        ): Promise<RTCSessionDescriptionInit | null> => {
          if (
            pendingIncomingOfferRef.current?.callId === targetCallId &&
            pendingIncomingOfferRef.current.offer?.sdp
          ) {
            return pendingIncomingOfferRef.current.offer;
          }
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (!activeCallRef.current || activeCallRef.current.callId !== targetCallId) {
              return null;
            }
            try {
              const pollRes = await apiRequest<{
                call: CallLogItem | null;
                offerSdp?: unknown;
                callerIceCandidates?: RTCIceCandidateInit[];
              }>(`/calls/active?callId=${encodeURIComponent(targetCallId)}`);
              if (
                !pollRes.call ||
                pollRes.call.id !== targetCallId ||
                (pollRes.call.status !== 'ringing' && pollRes.call.status !== 'accepted')
              ) {
                return null;
              }
              if (Array.isArray(pollRes.callerIceCandidates)) {
                let seenSet = syncedCandidatesRef.current.get(targetCallId);
                if (!seenSet) {
                  seenSet = new Set();
                  syncedCandidatesRef.current.set(targetCallId, seenSet);
                }
                for (const cand of pollRes.callerIceCandidates) {
                  const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
                  if (!seenSet.has(key)) {
                    seenSet.add(key);
                    void handleRemoteIceCandidate(cand, targetCallId);
                  }
                }
              }
              const parsed = normalizeOfferSdp(pollRes.offerSdp);
              if (parsed?.sdp) {
                pendingIncomingOfferRef.current = { callId: targetCallId, offer: parsed };
                return parsed;
              }
            } catch {
              // Continue waiting until deadline
            }
            if (
              pendingIncomingOfferRef.current?.callId === targetCallId &&
              pendingIncomingOfferRef.current.offer?.sdp
            ) {
              return pendingIncomingOfferRef.current.offer;
            }
            await new Promise((resolve) => window.setTimeout(resolve, 300));
            if (
              pendingIncomingOfferRef.current?.callId === targetCallId &&
              pendingIncomingOfferRef.current.offer?.sdp
            ) {
              return pendingIncomingOfferRef.current.offer;
            }
          }
          return pendingIncomingOfferRef.current?.callId === targetCallId
            ? pendingIncomingOfferRef.current.offer
            : null;
        };

        const offer = await waitForIncomingOffer(current.callId, 15000);
        if (!offer || !offer.sdp) {
          if (!activeCallRef.current || activeCallRef.current.callId !== current.callId) {
            return;
          }
          throw new Error('This call has already ended.');
        }

        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        remoteDescSetRef.current = true;
        await flushPendingIce(pc, current.callId);
        await ensureSendRecvAudioTransceivers(pc, sender.track);

        if (icePollTimerRef.current !== null) {
          window.clearInterval(icePollTimerRef.current);
        }
        icePollTimerRef.current = window.setInterval(async () => {
          const curr = activeCallRef.current;
          if (!curr || curr.callId !== current.callId || curr.state === 'active') {
            if (icePollTimerRef.current !== null) {
              window.clearInterval(icePollTimerRef.current);
              icePollTimerRef.current = null;
            }
            return;
          }
          try {
            const res = await apiRequest<{
              call?: CallLogItem | null;
              callerIceCandidates?: RTCIceCandidateInit[];
            }>(`/calls/active?callId=${encodeURIComponent(current.callId)}`);
            if (!res.call || res.call.id !== current.callId || ['rejected', 'busy', 'ended', 'missed', 'failed'].includes(res.call.status)) {
              cleanupCallResources();
              notifyConvCallChanged(resolvedConvId);
              void refreshCallHistory();
              showToast('Voice call ended.', 'info');
              return;
            }
            if (Array.isArray(res.callerIceCandidates)) {
              let seenSet = syncedCandidatesRef.current.get(current.callId);
              if (!seenSet) {
                seenSet = new Set();
                syncedCandidatesRef.current.set(current.callId, seenSet);
              }
              for (const cand of res.callerIceCandidates) {
                const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
                if (!seenSet.has(key)) {
                  seenSet.add(key);
                  void handleRemoteIceCandidate(cand, current.callId);
                }
              }
            }
          } catch {
            // Ignore transient poll errors
          }
        }, 1500);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        if (
          resolvedSignalingMode === 'firestore' &&
          resolvedFsId &&
          myFbUid &&
          answer.sdp
        ) {
          try {
            await vc.acceptFirestoreCallSession(resolvedFsId, answer.sdp);
          } catch {
            // Fall back cleanly via WS
          }
        }

        sendWsEvent('call:signal', {
          callId: current.callId,
          conversationId: resolvedConvId,
          targetUserId: resolvedPeer.id,
          signalType: 'answer',
          payload: { sdp: answer.sdp, type: answer.type },
        });

        const effectiveSignalingMode =
          resolvedSignalingMode === 'firestore' && !myFbUid ? 'websocket' : resolvedSignalingMode;

        const initialCalleeIce =
          calleeIceBufferRef.current?.callId === current.callId
            ? calleeIceBufferRef.current.candidates.splice(0, 24)
            : [];

        const patchRes = await fetch(`/api/calls/${encodeURIComponent(current.callId)}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...(getAuthToken() ? { Authorization: `Bearer ${getAuthToken()}` } : {}),
          },
          body: JSON.stringify({
            status: 'accepted',
            signalingMode: effectiveSignalingMode,
            answerSdp: answer.sdp,
            ...(initialCalleeIce.length > 0 ? { calleeIceCandidates: initialCalleeIce } : {}),
          }),
        });

        if (!patchRes.ok) {
          if (patchRes.status === 409 || patchRes.status === 403) {
            callLog('callee', `Accept call rejected with status ${patchRes.status} — call already ended`);
            showToast('This call has already ended.', 'info');
            cleanupCallResources();
            return;
          }
          const errJson = await patchRes.json().catch(() => ({}));
          throw new Error((errJson as { error?: string }).error || 'Failed to accept call.');
        }

        if (connectingTimeoutRef.current === null && activeCallRef.current?.state !== 'active') {
          connectingTimeoutRef.current = window.setTimeout(() => {
            connectingTimeoutRef.current = null;
            const live = activeCallRef.current;
            if (
              live &&
              live.callId === current.callId &&
              (live.state === 'connecting' || live.state === 'ringing')
            ) {
              callError('conn', `Call connecting timed out after ${CONNECTING_TIMEOUT_MS / 1000}s`);
              const toastMsg = !live.hasTurnRelay
                ? "Couldn't connect the call. A TURN relay is required on mobile data."
                : 'Network issue. Please try again.';
              void markCallEndedAndCleanup('failed', 'hangup', toastMsg);
            }
          }, CONNECTING_TIMEOUT_MS);
        }

        if (resolvedConvId) {
          notifyConvCallChanged(resolvedConvId);
        }
        void refreshCallHistory();
      } catch (err) {
        await markCallEndedAndCleanup(
          'failed',
          'hangup',
          err instanceof Error ? err.message : 'Unable to connect voice call.'
        );
      }
    },
    [
      cleanupCallResources,
      createConfiguredPeerConnection,
      ensureSendRecvAudioTransceivers,
      flushPendingIce,
      handleRemoteIceCandidate,
      markCallEndedAndCleanup,
      notifyConvCallChanged,
      refreshCallHistory,
      sendWsEvent,
      setCallAudioMode,
      showToast,
    ]
  );

  const rejectIncomingCall = useCallback(async () => {
    const current = activeCallRef.current;
    if (!current || current.direction !== 'incoming') return;
    await markCallEndedAndCleanup('rejected', 'reject');
  }, [markCallEndedAndCleanup]);

  const endActiveCall = useCallback(async () => {
    const current = activeCallRef.current;
    if (!current) return;
    if (current.direction === 'incoming' && current.state === 'incoming') {
      await markCallEndedAndCleanup('rejected', 'reject');
      return;
    }
    if (
      current.direction === 'outgoing' &&
      (current.state === 'ringing' || current.state === 'calling' || current.state === 'initiating')
    ) {
      await markCallEndedAndCleanup('missed', 'hangup');
      return;
    }
    await markCallEndedAndCleanup('ended', 'hangup');
  }, [markCallEndedAndCleanup]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    const current = activeCallRef.current;
    if (!current) return;
    const nextMuted = !current.muted;
    if (stream) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
    }
    setActiveCall((prev) => (prev ? { ...prev, muted: nextMuted } : prev));
  }, []);

  const speakerSupported =
    typeof window !== 'undefined' &&
    typeof HTMLMediaElement !== 'undefined' &&
    'setSinkId' in HTMLMediaElement.prototype;

  const toggleSpeaker = useCallback(async () => {
    const current = activeCallRef.current;
    if (!current) return;
    const nextSpeaker = !current.speakerEnabled;
    const audioEl = remoteAudioRef.current as (HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    }) | null;

    if (typeof window.P2PNative?.setSpeaker === 'function') {
      try {
        window.P2PNative.setSpeaker(nextSpeaker);
      } catch {
        // Ignore native speaker routing error
      }
    } else if (audioEl && typeof audioEl.setSinkId === 'function' && navigator.mediaDevices?.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter((d) => d.kind === 'audiooutput');
        if (outputs.length > 0) {
          const preferred = nextSpeaker
            ? outputs.find((d) => /speaker/i.test(d.label)) ||
              outputs.find((d) => d.deviceId !== 'communications' && d.deviceId !== 'default') ||
              outputs[0]
            : outputs.find((d) => /earpiece|headset|communications|default/i.test(d.label)) ||
              outputs[0];
          if (preferred?.deviceId) {
            await audioEl.setSinkId(preferred.deviceId);
          }
        }
      } catch {
        showToast('Audio output device switching is limited by this browser; use system volume/speaker controls.', 'info');
      }
    } else if (nextSpeaker) {
      showToast('Browser does not expose speaker routing directly; audio plays on your active system output.', 'info');
    }

    if (audioEl) {
      audioEl.volume = nextSpeaker ? 1.0 : 0.85;
    }
    setActiveCall((prev) => (prev ? { ...prev, speakerEnabled: nextSpeaker } : prev));
  }, [showToast]);

  const subscribeFirestoreForIncomingCall = useCallback(
    (params: {
      callId: string;
      conversationId: string;
      signalingMode: CallSignalingMode;
      firestoreCallId: string | null;
    }) => {
      if (
        params.signalingMode !== 'firestore' ||
        !params.firestoreCallId ||
        !firebaseUserRef.current?.emailVerified
      ) {
        return;
      }
      if (firestoreCallUnsubRef.current) {
        firestoreCallUnsubRef.current();
        firestoreCallUnsubRef.current = null;
      }
      void import('../lib/voiceCall.ts').then(({ subscribeFirestoreCallSession }) => {
        if (!activeCallRef.current || activeCallRef.current.callId !== params.callId) return;
        firestoreCallUnsubRef.current = subscribeFirestoreCallSession(
          params.firestoreCallId!,
          (fsDoc: FirestoreCallDoc | null) => {
            if (!fsDoc) return;
            if (
              fsDoc.offerSdp &&
              (!pendingIncomingOfferRef.current ||
                pendingIncomingOfferRef.current.callId !== params.callId)
            ) {
              pendingIncomingOfferRef.current = {
                callId: params.callId,
                offer: { type: 'offer', sdp: fsDoc.offerSdp },
              };
              if (pendingAutoAcceptCallIdRef.current === params.callId) {
                pendingAutoAcceptCallIdRef.current = null;
                void acceptIncomingCall({ forceAutoAnswer: true });
              }
            }
            if (
              (fsDoc.status === 'ended' || fsDoc.status === 'missed') &&
              activeCallRef.current?.callId === params.callId
            ) {
              cleanupCallResources();
              notifyConvCallChanged(params.conversationId);
              void refreshCallHistory();
            }
          }
        );
      });
    },
    [acceptIncomingCall, cleanupCallResources, notifyConvCallChanged, refreshCallHistory]
  );

  // Listen to authenticated WebSocket call events (`call:incoming`, `call:signal`, `call:status`)
  useEffect(() => {
    const unsub = subscribeWs(async (event, data) => {
      const me = userRef.current;
      if (!me) return;

      if (event === 'call:incoming') {
        const call = data.call as CallLogItem | undefined;
        const caller = data.caller as PeerUser | undefined;
        if (!call || !caller || call.callerId === me.id) return;

        // If already on another live (non-provisional) call, signal busy cleanly
        if (
          activeCallRef.current &&
          activeCallRef.current.callId !== call.id &&
          !activeCallRef.current.provisional
        ) {
          sendWsEvent('call:signal', {
            callId: call.id,
            conversationId: call.conversationId,
            targetUserId: caller.id,
            signalType: 'busy',
            payload: {},
          });
          void apiRequest(`/calls/${call.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'busy' }),
          }).catch(() => {});
          return;
        }

        const initialOffer = normalizeOfferSdp(data.offerSdp);
        if (initialOffer?.sdp) {
          pendingIncomingOfferRef.current = { callId: call.id, offer: initialOffer };
        }
        if (Array.isArray(data.callerIceCandidates)) {
          let seenSet = syncedCandidatesRef.current.get(call.id);
          if (!seenSet) {
            seenSet = new Set();
            syncedCandidatesRef.current.set(call.id, seenSet);
          }
          for (const cand of data.callerIceCandidates as RTCIceCandidateInit[]) {
            const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
            if (!seenSet.has(key)) {
              seenSet.add(key);
              void handleRemoteIceCandidate(cand, call.id);
            }
          }
        }

        const existing = activeCallRef.current;
        if (existing && existing.callId === call.id) {
          // Hydrate real caller details without overwriting 'connecting'/'active'
          const updated: ActiveCallSession = {
            ...existing,
            conversationId: call.conversationId,
            peer: caller,
            signalingMode: call.signalingMode,
            firestoreCallId: call.firestoreCallId,
            callerFirebaseUid: caller.firebaseUid || null,
            calleeFirebaseUid: me.firebaseUid || null,
            provisional: false,
          };
          activeCallRef.current = updated;
          setActiveCall(updated);
          subscribeFirestoreForIncomingCall({
            callId: call.id,
            conversationId: call.conversationId,
            signalingMode: call.signalingMode,
            firestoreCallId: call.firestoreCallId,
          });
          return;
        }

        remoteDescSetRef.current = false;
        setCallMinimized(false);
        const incomingSession: ActiveCallSession = {
          callId: call.id,
          conversationId: call.conversationId,
          direction: 'incoming',
          peer: caller,
          state: 'incoming',
          signalingMode: call.signalingMode,
          firestoreCallId: call.firestoreCallId,
          calleeFirebaseUid: me.firebaseUid || null,
          callerFirebaseUid: caller.firebaseUid || null,
          relayMode: 'stun-only',
          hasTurnRelay: false,
          muted: false,
          speakerEnabled: readAutoSpeakerPref(),
          durationSeconds: 0,
          answeredAtMs: null,
          provisional: false,
        };
        activeCallRef.current = incomingSession;
        setActiveCall(incomingSession);

        void apiRequest(`/calls/${call.id}/ringing-ack`, { method: 'POST' }).catch(() => {});
        sendWsEvent('call:signal', {
          callId: call.id,
          conversationId: call.conversationId,
          targetUserId: caller.id,
          signalType: 'ringing-ack',
          payload: {},
        });

        const isAppInForeground =
          document.visibilityState === 'visible' && document.hasFocus();
        const hasOsNotifPermission = getNotificationPermission() === 'granted';

        if (isAppInForeground || !hasOsNotifPermission || isNativeAndroid()) {
          if (isNotificationSoundEnabled()) {
            startIncomingRingtone();
          }
        }

        if (!isAppInForeground && hasOsNotifPermission && !isNativeAndroid()) {
          void showIncomingBrowserNotification({
            title: `${caller.displayName} (@${caller.username})`,
            body: 'Incoming voice call · End-to-end encrypted audio',
            icon: caller.avatarUrl || '/pwa-192x192.png',
            tag: `p2p-call-${call.id}`,
            requireInteraction: true,
            vibrate: [400, 200, 400, 200, 400, 200, 400],
            actions: [
              { action: 'answer', title: 'Accept' },
              { action: 'decline', title: 'Decline' },
            ],
            data: {
              type: 'incoming_call',
              callId: call.id,
              conversationId: call.conversationId,
              callerName: caller.displayName,
              callerUsername: caller.username,
              callerAvatarUrl: caller.avatarUrl,
              url: `/chats/${call.conversationId}?callId=${encodeURIComponent(call.id)}`,
            },
          });
        }

        subscribeFirestoreForIncomingCall({
          callId: call.id,
          conversationId: call.conversationId,
          signalingMode: call.signalingMode,
          firestoreCallId: call.firestoreCallId,
        });
        return;
      }

      if (event === 'call:signal') {
        const callId = String(data.callId || '');
        const signalType = String(data.signalType || '');
        const payload = (data.payload || {}) as Record<string, unknown>;
        const curr = activeCallRef.current;

        if (signalType === 'offer') {
          const sdpStr = extractSdpString(payload.sdp ?? payload);
          if (sdpStr) {
            if (
              payload.iceRestart &&
              curr &&
              curr.callId === callId &&
              curr.direction === 'incoming' &&
              pcRef.current
            ) {
              const activePc = pcRef.current;
              try {
                await activePc.setRemoteDescription(
                  new RTCSessionDescription({ type: 'offer', sdp: sdpStr })
                );
                await flushPendingIce(activePc, callId);
                const localAudioTrack = localStreamRef.current?.getAudioTracks()?.[0] ?? null;
                await ensureSendRecvAudioTransceivers(activePc, localAudioTrack);
                const restartAnswer = await activePc.createAnswer();
                await activePc.setLocalDescription(restartAnswer);
                sendWsEvent('call:signal', {
                  callId,
                  conversationId: curr.conversationId,
                  targetUserId: curr.peer.id,
                  signalType: 'answer',
                  payload: { sdp: restartAnswer.sdp, type: restartAnswer.type, iceRestart: true },
                });
              } catch (e) {
                callError('callee', 'ICE restart answer failed', e);
              }
              return;
            }
            pendingIncomingOfferRef.current = {
              callId,
              offer: { type: 'offer', sdp: sdpStr },
            };
            if (pendingAutoAcceptCallIdRef.current === callId) {
              pendingAutoAcceptCallIdRef.current = null;
              void acceptIncomingCall({ forceAutoAnswer: true });
            }
          }
          return;
        }

        if (signalType === 'ice-candidate' && payload.candidate) {
          await handleRemoteIceCandidate(payload.candidate as RTCIceCandidateInit, callId);
          return;
        }

        if (!curr || curr.callId !== callId) return;

        if (signalType === 'ringing-ack') {
          if (curr.direction === 'outgoing' && curr.state === 'calling') {
            activeCallRef.current = { ...curr, state: 'ringing' };
            setActiveCall((prev) =>
              prev && prev.callId === callId && prev.direction === 'outgoing' && prev.state === 'calling'
                ? { ...prev, state: 'ringing' }
                : prev
            );
            if (startedRingbackForCallRef.current !== callId) {
              startedRingbackForCallRef.current = callId;
              if (isNotificationSoundEnabled()) {
                startOutgoingRingback();
              }
            }
          }
          return;
        }

        if (signalType === 'answer') {
          const pc = pcRef.current;
          const isIceRestart = Boolean(payload.iceRestart);
          const sdpStr = extractSdpString(payload.sdp ?? payload);
          if (pc && sdpStr && (!remoteDescSetRef.current || isIceRestart)) {
            stopOutgoingRingback();
            if (ringTimeoutRef.current !== null) {
              window.clearTimeout(ringTimeoutRef.current);
              ringTimeoutRef.current = null;
            }
            try {
              await pc.setRemoteDescription(
                new RTCSessionDescription({ type: 'answer', sdp: sdpStr })
              );
              remoteDescSetRef.current = true;
              await flushPendingIce(pc, callId);
              if (!isIceRestart) {
                setActiveCall((prev) => {
                  if (!prev || prev.callId !== callId) return prev;
                  const next = { ...prev, state: 'connecting' as const };
                  activeCallRef.current = next;
                  return next;
                });
              }
              if (connectingTimeoutRef.current === null && activeCallRef.current?.state !== 'active') {
                connectingTimeoutRef.current = window.setTimeout(() => {
                  connectingTimeoutRef.current = null;
                  const live = activeCallRef.current;
                  if (
                    live &&
                    live.callId === callId &&
                    (live.state === 'connecting' || live.state === 'ringing')
                  ) {
                    callError('conn', `Call connecting timed out after ${CONNECTING_TIMEOUT_MS / 1000}s`);
                    const toastMsg = !live.hasTurnRelay
                      ? "Couldn't connect the call. A TURN relay is required on mobile data."
                      : 'Network issue. Please try again.';
                    void markCallEndedAndCleanup('failed', 'hangup', toastMsg);
                  }
                }, CONNECTING_TIMEOUT_MS);
              }
            } catch {
              // Ignore duplicate answer
            }
          }
          return;
        }

        if (signalType === 'hangup' || signalType === 'reject' || signalType === 'busy') {
          const convId = curr.conversationId;
          const peerName = curr.peer.username;
          cleanupCallResources();
          notifyConvCallChanged(convId);
          void refreshCallHistory();
          if (signalType === 'reject') {
            showToast(`@${peerName || curr.peer.displayName} declined the call.`, 'info');
          } else if (signalType === 'busy') {
            showToast(`@${peerName || curr.peer.displayName} is busy on another call.`, 'info');
          } else {
            showToast('Voice call ended.', 'info');
          }
          return;
        }
      }

      if (event === 'call:status') {
        const call = data.call as CallLogItem | undefined;
        if (!call) return;
        notifyConvCallChanged(call.conversationId);
        void refreshCallHistory();

        const curr = activeCallRef.current;
        if (
          curr &&
          curr.callId === call.id &&
          ['rejected', 'missed', 'ended', 'busy', 'failed'].includes(call.status)
        ) {
          const peerName = curr.peer.username;
          cleanupCallResources();
          if (call.status === 'rejected') {
            showToast(`@${peerName || curr.peer.displayName} declined the call.`, 'info');
          } else if (call.status === 'busy') {
            showToast(`@${peerName || curr.peer.displayName} is busy.`, 'info');
          }
        }
      }
    });
    return unsub;
  }, [
    acceptIncomingCall,
    cleanupCallResources,
    ensureSendRecvAudioTransceivers,
    flushPendingIce,
    handleRemoteIceCandidate,
    markCallEndedAndCleanup,
    notifyConvCallChanged,
    refreshCallHistory,
    sendWsEvent,
    showToast,
    subscribeFirestoreForIncomingCall,
    subscribeWs,
  ]);

  const syncActiveCallFromServer = useCallback(
    async (preferredCallId?: string | null, callAction?: string | null) => {
      if (!userRef.current && !getAuthToken()) {
        // Still allow cookie-authenticated sync if explicit intent was supplied
        if (!preferredCallId && !callAction) return;
      }
      if (syncingActiveCallRef.current) {
        if (preferredCallId || callAction) {
          const existing = queuedSyncIntentRef.current;
          queuedSyncIntentRef.current = {
            preferredCallId: preferredCallId || existing?.preferredCallId || null,
            callAction:
              callAction === 'answer' || existing?.callAction === 'answer'
                ? 'answer'
                : callAction || existing?.callAction || null,
          };
        }
        return;
      }
      syncingActiveCallRef.current = true;
      try {
        const qs = preferredCallId ? `?callId=${encodeURIComponent(preferredCallId)}` : '';
        const res = await apiRequest<{
          call: CallLogItem | null;
          endedCallStatus?: string | null;
          peer?: PeerUser | null;
          offerSdp?: unknown;
          callerIceCandidates?: RTCIceCandidateInit[];
          calleeOnline?: boolean;
        }>(`/calls/active${qs}`);

        const call = res.call;
        const peer = res.peer;
        if (!call || !peer) {
          if (activeCallRef.current && activeCallRef.current.callId !== 'pending') {
            cleanupCallResources();
          }
          if (preferredCallId) {
            void refreshCallHistory();
            showToast(
              res.endedCallStatus === 'rejected'
                ? 'Call was declined.'
                : 'Incoming call ended or was missed.',
              'info'
            );
          }
          return;
        }

        if (call.direction === 'incoming' && (call.status === 'ringing' || call.status === 'accepted')) {
          const normalizedOffer = normalizeOfferSdp(res.offerSdp);
          if (normalizedOffer?.sdp) {
            pendingIncomingOfferRef.current = { callId: call.id, offer: normalizedOffer };
          }
          if (Array.isArray(res.callerIceCandidates) && res.callerIceCandidates.length > 0) {
            let seenSet = syncedCandidatesRef.current.get(call.id);
            if (!seenSet) {
              seenSet = new Set();
              syncedCandidatesRef.current.set(call.id, seenSet);
            }
            for (const cand of res.callerIceCandidates) {
              const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
              if (!seenSet.has(key)) {
                seenSet.add(key);
                void handleRemoteIceCandidate(cand, call.id);
              }
            }
          }

          const existing = activeCallRef.current;
          const me = userRef.current;
          if (!existing || existing.callId !== call.id) {
            const incomingSession: ActiveCallSession = {
              callId: call.id,
              conversationId: call.conversationId,
              direction: 'incoming',
              peer,
              state: callAction === 'answer' ? 'connecting' : 'incoming',
              signalingMode: call.signalingMode,
              firestoreCallId: call.firestoreCallId,
              calleeFirebaseUid: me?.firebaseUid || null,
              callerFirebaseUid: peer.firebaseUid || null,
              relayMode: 'stun-only',
              hasTurnRelay: false,
              muted: false,
              speakerEnabled: readAutoSpeakerPref(),
              durationSeconds: 0,
              answeredAtMs: null,
              provisional: false,
            };
            activeCallRef.current = incomingSession;
            setCallMinimized(false);
            setActiveCall(incomingSession);

            if (call.status === 'ringing') {
              void apiRequest(`/calls/${call.id}/ringing-ack`, { method: 'POST' }).catch(() => {});
              sendWsEvent('call:signal', {
                callId: call.id,
                conversationId: call.conversationId,
                targetUserId: peer.id,
                signalType: 'ringing-ack',
                payload: {},
              });
            }
            if (isNotificationSoundEnabled() && callAction !== 'answer') {
              startIncomingRingtone();
            }
          } else {
            // Upgrade provisional session cleanly without clobbering active/connecting state
            const updated: ActiveCallSession = {
              ...existing,
              conversationId: call.conversationId,
              peer,
              signalingMode: call.signalingMode,
              firestoreCallId: call.firestoreCallId,
              callerFirebaseUid: peer.firebaseUid || null,
              calleeFirebaseUid: me?.firebaseUid || existing.calleeFirebaseUid,
              state:
                callAction === 'answer' && existing.state === 'incoming'
                  ? 'connecting'
                  : existing.state,
              provisional: false,
            };
            activeCallRef.current = updated;
            setActiveCall(updated);
          }

          subscribeFirestoreForIncomingCall({
            callId: call.id,
            conversationId: call.conversationId,
            signalingMode: call.signalingMode,
            firestoreCallId: call.firestoreCallId,
          });

          if (callAction === 'answer') {
            pendingAutoAcceptCallIdRef.current = null;
            if (acceptingCallIdRef.current !== call.id && !pcRef.current) {
              await acceptIncomingCall({ forceAutoAnswer: true });
            }
          }
        }
      } catch {
        // Non-fatal
      } finally {
        syncingActiveCallRef.current = false;
        const queued = queuedSyncIntentRef.current;
        if (queued) {
          queuedSyncIntentRef.current = null;
          void syncActiveCallFromServer(queued.preferredCallId, queued.callAction);
        }
      }
    },
    [
      acceptIncomingCall,
      cleanupCallResources,
      handleRemoteIceCandidate,
      refreshCallHistory,
      sendWsEvent,
      showToast,
      subscribeFirestoreForIncomingCall,
    ]
  );

  // Apply live call intent (from p2p:native, SW postMessage, or URL) with 0ms UI hydration & clean URL normalization
  const handleIncomingCallIntent = useCallback(
    (intent: IncomingCallIntent) => {
      if (!intent.callId && !intent.callAction) return;
      clearStoredCallIntent();
      pendingNotifIntentRef.current = null;

      if (intent.callId) {
        const existing = activeCallRef.current;
        if (!existing || existing.callId !== intent.callId) {
          const peer = resolvePeerForCallIntent(intent);
          const session: ActiveCallSession = {
            callId: intent.callId,
            conversationId: intent.conversationId || '',
            direction: 'incoming',
            peer,
            state: intent.callAction === 'answer' ? 'connecting' : 'incoming',
            signalingMode: 'websocket',
            firestoreCallId: null,
            calleeFirebaseUid: userRef.current?.firebaseUid || null,
            callerFirebaseUid: peer.firebaseUid || null,
            relayMode: 'stun-only',
            hasTurnRelay: false,
            muted: false,
            speakerEnabled: readAutoSpeakerPref(),
            durationSeconds: 0,
            answeredAtMs: null,
            provisional: true,
          };
          activeCallRef.current = session;
          setCallMinimized(false);
          setActiveCall(session);
        } else if (intent.callAction === 'answer' && existing.state === 'incoming') {
          setCallMinimized(false);
          void acceptIncomingCall({ forceAutoAnswer: true });
        }
      }

      if (intent.conversationId) {
        const cleanConvPath = `/chats/${intent.conversationId}`;
        const currentBrowserPath = `${window.location.pathname}${window.location.search}`;
        if (stripCallParamsFromUrl(currentBrowserPath) !== cleanConvPath || currentBrowserPath.includes('callId=')) {
          navigateTo(cleanConvPath, { replace: true, scrollTop: false });
        }
      } else {
        const cleanCurrent = stripCallParamsFromUrl(`${window.location.pathname}${window.location.search}`);
        if (cleanCurrent !== `${window.location.pathname}${window.location.search}`) {
          navigateTo(cleanCurrent, { replace: true, scrollTop: false });
        }
      }

      void syncActiveCallFromServer(intent.callId, intent.callAction);
    },
    [acceptIncomingCall, syncActiveCallFromServer]
  );

  // Hydrate pending incoming calls from server on boot, login, reconnect, focus, SW click, and native intents
  useEffect(() => {
    const initialIntent =
      pendingNotifIntentRef.current ||
      parseCallIntentFromUrl(`${window.location.pathname}${window.location.search}`);

    if (initialIntent && (initialIntent.callId || initialIntent.callAction)) {
      pendingNotifIntentRef.current = null;
      clearStoredCallIntent();
      const cleanCurrent = stripCallParamsFromUrl(`${window.location.pathname}${window.location.search}`);
      if (cleanCurrent !== `${window.location.pathname}${window.location.search}`) {
        navigateTo(cleanCurrent, { replace: true, scrollTop: false });
      }
      void syncActiveCallFromServer(initialIntent.callId, initialIntent.callAction);
    } else if (!initializing && user?.id) {
      void syncActiveCallFromServer(null, null);
    }
  }, [initializing, syncActiveCallFromServer, user?.id, wsConnected]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncActiveCallFromServer();
      }
    };
    const onCallIntentEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<IncomingCallIntent | undefined>).detail;
      if (detail) {
        handleIncomingCallIntent(detail);
      }
    };
    const onSwMessage = (evt: MessageEvent) => {
      const data = evt.data as {
        type?: string;
        callId?: string | null;
        callAction?: string | null;
        conversationId?: string | null;
        callerName?: string | null;
        callerUsername?: string | null;
        callerAvatarUrl?: string | null;
        url?: string | null;
      } | null;
      if (data?.type === 'p2p:incoming-call') {
        handleIncomingCallIntent({
          callId: data.callId || null,
          callAction: data.callAction || null,
          conversationId: data.conversationId || null,
          callerName: data.callerName || null,
          callerUsername: data.callerUsername || null,
          callerAvatarUrl: data.callerAvatarUrl || null,
          url: data.url || null,
          capturedAt: Date.now(),
        });
      } else if (data?.type === 'p2p:call-declined-from-sw') {
        const curr = activeCallRef.current;
        if (curr && (!data.callId || curr.callId === data.callId)) {
          const convId = curr.conversationId;
          cleanupCallResources();
          notifyConvCallChanged(convId);
        }
        void refreshCallHistory();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('p2p:call-intent', onCallIntentEvent);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('p2p:call-intent', onCallIntentEvent);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [
    cleanupCallResources,
    handleIncomingCallIntent,
    notifyConvCallChanged,
    refreshCallHistory,
    syncActiveCallFromServer,
  ]);

  // Lightweight status poll while incoming call is still ringing so cancelled/missed calls close immediately
  useEffect(() => {
    if (!activeCall || activeCall.direction !== 'incoming' || activeCall.state !== 'incoming' || !activeCall.callId) {
      if (incomingStatusPollRef.current !== null) {
        window.clearInterval(incomingStatusPollRef.current);
        incomingStatusPollRef.current = null;
      }
      return;
    }
    const callId = activeCall.callId;
    const convId = activeCall.conversationId;
    const pollInterval = wsConnected ? 2600 : 1400;
    incomingStatusPollRef.current = window.setInterval(async () => {
      const live = activeCallRef.current;
      if (!live || live.callId !== callId || live.state !== 'incoming') {
        if (incomingStatusPollRef.current !== null) {
          window.clearInterval(incomingStatusPollRef.current);
          incomingStatusPollRef.current = null;
        }
        return;
      }
      try {
        const res = await apiRequest<{
          call: CallLogItem | null;
          offerSdp?: unknown;
          callerIceCandidates?: RTCIceCandidateInit[];
        }>(`/calls/active?callId=${encodeURIComponent(callId)}`);
        if (!res.call || res.call.id !== callId || res.call.status !== 'ringing') {
          if (res.call?.status === 'accepted' && acceptingCallIdRef.current === callId) return;
          cleanupCallResources();
          if (convId) notifyConvCallChanged(convId);
          void refreshCallHistory();
          return;
        }
        const normalizedOffer = normalizeOfferSdp(res.offerSdp);
        if (normalizedOffer?.sdp) {
          pendingIncomingOfferRef.current = { callId, offer: normalizedOffer };
        }
        if (Array.isArray(res.callerIceCandidates)) {
          let seenSet = syncedCandidatesRef.current.get(callId);
          if (!seenSet) {
            seenSet = new Set();
            syncedCandidatesRef.current.set(callId, seenSet);
          }
          for (const cand of res.callerIceCandidates) {
            const key = `${cand.candidate || ''}|${cand.sdpMid || ''}|${cand.sdpMLineIndex ?? ''}`;
            if (!seenSet.has(key)) {
              seenSet.add(key);
              void handleRemoteIceCandidate(cand, callId);
            }
          }
        }
      } catch {
        // Non-fatal
      }
    }, pollInterval);

    return () => {
      if (incomingStatusPollRef.current !== null) {
        window.clearInterval(incomingStatusPollRef.current);
        incomingStatusPollRef.current = null;
      }
    };
  }, [
    activeCall?.callId,
    activeCall?.conversationId,
    activeCall?.direction,
    activeCall?.state,
    cleanupCallResources,
    handleRemoteIceCandidate,
    notifyConvCallChanged,
    refreshCallHistory,
    wsConnected,
  ]);

  // Only end genuinely active calls when the tab itself is explicitly unloaded (never on pagehide/bfcache/incoming)
  useEffect(() => {
    const sendKeepaliveEnd = () => {
      const curr = activeCallRef.current;
      if (!curr || !curr.callId || curr.callId === 'pending') return;
      if (curr.state !== 'active' && curr.state !== 'reconnecting') return;
      const token = getAuthToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      try {
        void fetch(`/api/calls/${encodeURIComponent(curr.callId)}`, {
          method: 'PATCH',
          keepalive: true,
          credentials: 'include',
          headers,
          body: JSON.stringify({ status: 'ended' }),
        });
      } catch {
        // Best-effort keepalive
      }
    };

    window.addEventListener('beforeunload', sendKeepaliveEnd);
    return () => {
      window.removeEventListener('beforeunload', sendKeepaliveEnd);
    };
  }, []);

  // Firestore real-time incoming call listener (when user linked Google Firebase Auth)
  useEffect(() => {
    if (!user?.id || !firebaseUser?.emailVerified) return;
    let active = true;
    let unsub: (() => void) | null = null;
    void import('../lib/voiceCall.ts').then(({ subscribeIncomingFirestoreCalls }) => {
      if (!active) return;
      unsub = subscribeIncomingFirestoreCalls(firebaseUser.uid, (calls) => {
        for (const fsCall of calls) {
          if (firestoreHandledOfferIdsRef.current.has(fsCall.callId)) continue;
          firestoreHandledOfferIdsRef.current.add(fsCall.callId);
          if (activeCallRef.current?.firestoreCallId === fsCall.callId && fsCall.offerSdp) {
            pendingIncomingOfferRef.current = {
              callId: activeCallRef.current.callId,
              offer: { type: 'offer', sdp: fsCall.offerSdp },
            };
            if (pendingAutoAcceptCallIdRef.current === activeCallRef.current.callId) {
              pendingAutoAcceptCallIdRef.current = null;
              void acceptIncomingCall({ forceAutoAnswer: true });
            }
          }
        }
      });
    });
    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, [acceptIncomingCall, firebaseUser?.emailVerified, firebaseUser?.uid, user?.id]);

  const subscribeConversationCallsChanged = useCallback(
    (fn: (conversationId: string) => void) => {
      convCallListenersRef.current.add(fn);
      return () => {
        convCallListenersRef.current.delete(fn);
      };
    },
    []
  );

  const canUseFirestoreSignaling = Boolean(
    user?.firebaseUid && firebaseUser?.emailVerified && firebaseUser.uid === user.firebaseUid
  );

  return (
    <CallContext.Provider
      value={{
        activeCall,
        callMinimized,
        setCallMinimized,
        callHistory,
        loadingHistory,
        missedCount,
        unseenMissedCount,
        firebaseUser,
        linkingGoogle,
        canUseFirestoreSignaling,
        speakerSupported,
        startVoiceCall,
        acceptIncomingCall,
        rejectIncomingCall,
        endActiveCall,
        toggleMute,
        toggleSpeaker,
        refreshCallHistory,
        clearAllCallHistory,
        markCallsSeen,
        linkGoogleForCalls,
        unlinkGoogleForCalls,
        subscribeConversationCallsChanged,
      }}
    >
      {children}
      {/* Off-screen audio element for remote WebRTC voice stream (avoids display:none WebView quirks) */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        style={{ position: 'fixed', width: 1, height: 1, opacity: 0, pointerEvents: 'none', left: -10, top: -10 }}
      />
    </CallContext.Provider>
  );
}

export function useCalls() {
  return useContext(CallContext);
}
