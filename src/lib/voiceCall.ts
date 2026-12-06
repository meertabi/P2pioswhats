import type { Unsubscribe } from 'firebase/firestore';
import { apiRequest } from './api.ts';
import type { IceServersResponse } from '../types/index.ts';

export const DEFAULT_FREE_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export interface FirestoreCallDoc {
  callId: string;
  conversationId: string;
  callerUserId: string;
  calleeUserId: string;
  callerUid: string;
  calleeUid: string;
  callType: 'audio';
  status: 'ringing' | 'accepted' | 'rejected' | 'missed' | 'ended' | 'busy';
  offerType: 'offer';
  offerSdp: string;
  answerType?: 'answer';
  answerSdp?: string;
}

export interface FirestoreCandidateDoc {
  candidateId: string;
  callId: string;
  senderUid: string;
  recipientUid: string;
  candidate: string;
  sdpMid?: string;
  sdpMLineIndex: number;
}

async function loadFirestoreModules() {
  const [firestore, firebase] = await Promise.all([
    import('firebase/firestore'),
    import('./firebase.ts'),
  ]);
  return { firestore, firebase };
}

export async function fetchIceServers(): Promise<IceServersResponse> {
  try {
    const res = await apiRequest<IceServersResponse>('/calls/ice-servers');
    if (Array.isArray(res?.iceServers) && res.iceServers.length > 0) {
      return res;
    }
  } catch {
    // Fallback to built-in free STUN servers
  }
  return {
    iceServers: DEFAULT_FREE_STUN_SERVERS,
    hasTurnRelay: false,
    relayMode: 'stun-only',
  };
}

export async function getUserAudioStream(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access is not supported in this browser.');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true },
        autoGainControl: { ideal: true },
        channelCount: { ideal: 1 },
      },
      video: false,
    });
  } catch {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
        },
        video: false,
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }
  }
  for (const track of stream.getAudioTracks()) {
    track.enabled = true;
  }
  return stream;
}

export { formatCallDuration } from './callHelpers.ts';

export async function createFirestoreCallSession(params: {
  firestoreCallId: string;
  conversationId: string;
  callerUserId: string;
  calleeUserId: string;
  callerUid: string;
  calleeUid: string;
  offerSdp: string;
}): Promise<void> {
  const path = `calls/${params.firestoreCallId}`;
  const { firestore, firebase } = await loadFirestoreModules();
  try {
    await firestore.setDoc(firestore.doc(firebase.db, 'calls', params.firestoreCallId), {
      callId: params.firestoreCallId,
      conversationId: params.conversationId,
      callerUserId: params.callerUserId,
      calleeUserId: params.calleeUserId,
      callerUid: params.callerUid,
      calleeUid: params.calleeUid,
      callType: 'audio',
      status: 'ringing',
      offerType: 'offer',
      offerSdp: params.offerSdp.slice(0, 32768),
      createdAt: firestore.serverTimestamp(),
      updatedAt: firestore.serverTimestamp(),
    });
  } catch (err) {
    firebase.handleFirestoreError(err, firebase.OperationType.CREATE, path);
  }
}

export async function acceptFirestoreCallSession(
  firestoreCallId: string,
  answerSdp: string
): Promise<void> {
  const path = `calls/${firestoreCallId}`;
  const { firestore, firebase } = await loadFirestoreModules();
  try {
    await firestore.updateDoc(firestore.doc(firebase.db, 'calls', firestoreCallId), {
      status: 'accepted',
      answerType: 'answer',
      answerSdp: answerSdp.slice(0, 32768),
      updatedAt: firestore.serverTimestamp(),
    });
  } catch (err) {
    firebase.handleFirestoreError(err, firebase.OperationType.UPDATE, path);
  }
}

export async function finalizeFirestoreCallSession(
  firestoreCallId: string,
  status: 'rejected' | 'busy' | 'missed' | 'ended'
): Promise<void> {
  try {
    const { firestore, firebase } = await loadFirestoreModules();
    await firestore.updateDoc(firestore.doc(firebase.db, 'calls', firestoreCallId), {
      status,
      endedAt: firestore.serverTimestamp(),
      updatedAt: firestore.serverTimestamp(),
    });
  } catch {
    // Ignore if already ended/deleted on Firestore
  }
}

export async function addFirestoreIceCandidate(params: {
  firestoreCallId: string;
  role: 'caller' | 'callee';
  senderUid: string;
  recipientUid: string;
  candidate: RTCIceCandidateInit;
}): Promise<void> {
  if (!params.candidate.candidate) return;
  const subcollection = params.role === 'caller' ? 'callerCandidates' : 'calleeCandidates';
  const candidateId = crypto.randomUUID();
  const mline =
    typeof params.candidate.sdpMLineIndex === 'number' && Number.isFinite(params.candidate.sdpMLineIndex)
      ? Math.max(0, Math.min(16, Math.trunc(params.candidate.sdpMLineIndex)))
      : 0;

  try {
    const { firestore, firebase } = await loadFirestoreModules();
    const payload: Record<string, unknown> = {
      candidateId,
      callId: params.firestoreCallId,
      senderUid: params.senderUid,
      recipientUid: params.recipientUid,
      candidate: String(params.candidate.candidate).slice(0, 4096),
      sdpMLineIndex: mline,
      createdAt: firestore.serverTimestamp(),
    };

    if (typeof params.candidate.sdpMid === 'string' && params.candidate.sdpMid.length > 0) {
      payload.sdpMid = params.candidate.sdpMid.slice(0, 64);
    }

    await firestore.setDoc(
      firestore.doc(firebase.db, 'calls', params.firestoreCallId, subcollection, candidateId),
      payload
    );
  } catch {
    // Non-fatal if call just terminated before trailing ICE candidate flushed
  }
}

export function subscribeFirestoreCallSession(
  firestoreCallId: string,
  onUpdate: (data: FirestoreCallDoc | null) => void
): Unsubscribe {
  const path = `calls/${firestoreCallId}`;
  let unsub: Unsubscribe | null = null;
  let cancelled = false;

  void loadFirestoreModules()
    .then(({ firestore, firebase }) => {
      if (cancelled) return;
      unsub = firestore.onSnapshot(
        firestore.doc(firebase.db, 'calls', firestoreCallId),
        (snap) => {
          onUpdate(snap.exists() ? (snap.data() as FirestoreCallDoc) : null);
        },
        (err) => {
          try {
            firebase.handleFirestoreError(err, firebase.OperationType.GET, path);
          } catch {
            // Logged by handleFirestoreError
          }
        }
      );
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    if (unsub) unsub();
  };
}

export function subscribeFirestoreIceCandidates(params: {
  firestoreCallId: string;
  fromRole: 'caller' | 'callee';
  recipientUid: string;
  onCandidate: (candidate: RTCIceCandidateInit) => void;
}): Unsubscribe {
  const subcollection = params.fromRole === 'caller' ? 'callerCandidates' : 'calleeCandidates';
  const path = `calls/${params.firestoreCallId}/${subcollection}`;
  const seenIds = new Set<string>();
  let unsub: Unsubscribe | null = null;
  let cancelled = false;

  void loadFirestoreModules()
    .then(({ firestore, firebase }) => {
      if (cancelled) return;
      const q = firestore.query(
        firestore.collection(firebase.db, 'calls', params.firestoreCallId, subcollection),
        firestore.where('recipientUid', '==', params.recipientUid)
      );

      unsub = firestore.onSnapshot(
        q,
        (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type !== 'added') return;
            const data = change.doc.data() as FirestoreCandidateDoc;
            if (!data?.candidate || seenIds.has(change.doc.id)) return;
            seenIds.add(change.doc.id);
            params.onCandidate({
              candidate: data.candidate,
              sdpMid: data.sdpMid ?? undefined,
              sdpMLineIndex: data.sdpMLineIndex,
            });
          });
        },
        (err) => {
          try {
            firebase.handleFirestoreError(err, firebase.OperationType.LIST, path);
          } catch {
            // Logged by handleFirestoreError
          }
        }
      );
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    if (unsub) unsub();
  };
}

export function subscribeIncomingFirestoreCalls(
  myFirebaseUid: string,
  onIncoming: (calls: FirestoreCallDoc[]) => void
): Unsubscribe {
  const path = 'calls';
  let unsub: Unsubscribe | null = null;
  let cancelled = false;

  void loadFirestoreModules()
    .then(({ firestore, firebase }) => {
      if (cancelled) return;
      const q = firestore.query(
        firestore.collection(firebase.db, 'calls'),
        firestore.where('calleeUid', '==', myFirebaseUid),
        firestore.where('status', '==', 'ringing')
      );

      unsub = firestore.onSnapshot(
        q,
        (snapshot) => {
          const list = snapshot.docs.map((d) => d.data() as FirestoreCallDoc);
          onIncoming(list);
        },
        (err) => {
          try {
            firebase.handleFirestoreError(err, firebase.OperationType.LIST, path);
          } catch {
            // Logged by handleFirestoreError
          }
        }
      );
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    if (unsub) unsub();
  };
}
