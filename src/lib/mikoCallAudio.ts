export type MikoCallAgentState = 'connecting' | 'listening' | 'speaking' | 'thinking';

export type MikoCallEndReason =
  | 'hangup'
  | 'limit'
  | 'silence'
  | 'busy'
  | 'disabled'
  | 'unavailable'
  | 'error'
  | 'closed';

export interface MikoCallCaption {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

export interface MikoVoiceCallCallbacks {
  onReady?: (info: { remainingSeconds: number; pitchEn: number; pitchOther: number }) => void;
  onStateChange?: (state: MikoCallAgentState) => void;
  onLangChange?: (lang: string) => void;
  onCaption?: (caption: MikoCallCaption) => void;
  onEnded?: (reason: MikoCallEndReason) => void;
}

const ZERO_PCM_FRAME_640 = new Uint8Array(640);

const DOWNSAMPLE_WORKLET_CODE = `
class MikoPcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.srcCursor = 0;
    this.prevSample = 0;
    this.hasPrev = false;
    this.frameBuffer = new ArrayBuffer(640);
    this.frameView = new DataView(this.frameBuffer);
    this.framePos = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }
    const channel = input[0];
    const len = channel.length;

    if (!this.hasPrev) {
      this.prevSample = channel[0];
      this.hasPrev = true;
    }

    // Interpolate over virtual buffer [prevSample, channel[0..len-1]] (total length len + 1)
    while (this.srcCursor < len) {
      const idx = Math.floor(this.srcCursor);
      const frac = this.srcCursor - idx;
      const s0 = idx === 0 ? this.prevSample : channel[idx - 1];
      const s1 = channel[idx];
      const interp = s0 + (s1 - s0) * frac;
      const clamped = Math.max(-1, Math.min(1, interp));
      const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);

      this.frameView.setInt16(this.framePos * 2, int16, true);
      this.framePos++;

      if (this.framePos === 320) {
        const readyBuf = this.frameBuffer;
        this.port.postMessage(readyBuf, [readyBuf]);
        this.frameBuffer = new ArrayBuffer(640);
        this.frameView = new DataView(this.frameBuffer);
        this.framePos = 0;
      }

      this.srcCursor += this.ratio;
    }

    this.srcCursor -= len;
    this.prevSample = channel[len - 1];
    return true;
  }
}

registerProcessor('miko-pcm16-capture', MikoPcm16CaptureProcessor);
`;

export interface MikoVoiceCallController {
  setMuted: (muted: boolean) => void;
  hangup: () => void;
  destroy: () => void;
}

export async function startMikoVoiceCallSession(params: {
  token: string;
  initialPitchEn: number;
  initialPitchOther: number;
  callbacks: MikoVoiceCallCallbacks;
}): Promise<MikoVoiceCallController> {
  const { token, callbacks } = params;

  let pitchEn = params.initialPitchEn || 1.12;
  let pitchOther = params.initialPitchOther || 1.06;
  let currentLang = 'en';
  let isMuted = false;
  let isReady = false;
  let cleanedUp = false;
  let endReported = false;

  let micStream: MediaStream | null = null;
  let micCtx: AudioContext | null = null;
  let micSource: MediaStreamAudioSourceNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let silentGain: GainNode | null = null;
  let playbackCtx: AudioContext | null = null;
  let wakeLockSentinel: WakeLockSentinel | null = null;
  let ws: WebSocket | null = null;

  const activeSources = new Set<AudioBufferSourceNode>();
  let nextStartTime = 0;
  let captionSeq = 0;

  const stopAllPlayback = () => {
    for (const src of activeSources) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
      try {
        src.disconnect();
      } catch {
        // ignore
      }
    }
    activeSources.clear();
    nextStartTime = 0;
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;

    stopAllPlayback();

    if (workletNode) {
      try {
        workletNode.port.onmessage = null;
        workletNode.disconnect();
      } catch {
        // ignore
      }
      workletNode = null;
    }
    if (micSource) {
      try {
        micSource.disconnect();
      } catch {
        // ignore
      }
      micSource = null;
    }
    if (silentGain) {
      try {
        silentGain.disconnect();
      } catch {
        // ignore
      }
      silentGain = null;
    }
    if (micStream) {
      for (const track of micStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      micStream = null;
    }
    if (micCtx) {
      void micCtx.close().catch(() => {});
      micCtx = null;
    }
    if (playbackCtx) {
      void playbackCtx.close().catch(() => {});
      playbackCtx = null;
    }
    if (wakeLockSentinel) {
      void wakeLockSentinel.release().catch(() => {});
      wakeLockSentinel = null;
    }
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // ignore
      }
      ws = null;
    }
  };

  const reportEnd = (reason: MikoCallEndReason) => {
    cleanup();
    if (endReported) return;
    endReported = true;
    callbacks.onEnded?.(reason);
  };

  try {
    callbacks.onStateChange?.('connecting');

    // Request wake lock asynchronously (best-effort)
    if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      void navigator.wakeLock
        .request('screen')
        .then((sentinel) => {
          if (cleanedUp) {
            void sentinel.release().catch(() => {});
          } else {
            wakeLockSentinel = sentinel;
          }
        })
        .catch(() => {});
    }

    // Create playback context right inside user gesture chain
    try {
      playbackCtx = new AudioContext({ sampleRate: 24000 });
    } catch {
      playbackCtx = new AudioContext();
    }
    if (playbackCtx.state === 'suspended') {
      await playbackCtx.resume().catch(() => {});
    }

    // Acquire microphone stream & build AudioWorklet 16 kHz PCM16 pipeline
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    if (cleanedUp) {
      cleanup();
      return {
        setMuted: () => {},
        hangup: () => {},
        destroy: cleanup,
      };
    }

    micCtx = new AudioContext();
    if (micCtx.state === 'suspended') {
      await micCtx.resume().catch(() => {});
    }

    const blob = new Blob([DOWNSAMPLE_WORKLET_CODE], { type: 'application/javascript' });
    const workletUrl = URL.createObjectURL(blob);
    try {
      await micCtx.audioWorklet.addModule(workletUrl);
    } finally {
      URL.revokeObjectURL(workletUrl);
    }

    if (cleanedUp) {
      cleanup();
      return {
        setMuted: () => {},
        hangup: () => {},
        destroy: cleanup,
      };
    }

    micSource = micCtx.createMediaStreamSource(micStream);
    workletNode = new AudioWorkletNode(micCtx, 'miko-pcm16-capture');
    silentGain = micCtx.createGain();
    silentGain.gain.value = 0;

    workletNode.port.onmessage = (evt: MessageEvent<ArrayBuffer>) => {
      if (cleanedUp || !isReady || !ws || ws.readyState !== WebSocket.OPEN) return;
      if (isMuted) {
        ws.send(ZERO_PCM_FRAME_640);
      } else {
        ws.send(evt.data);
      }
    };

    micSource.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(micCtx.destination);

    // Connect WebSocket via relative host only
    const wsProtocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    const uiLang = encodeURIComponent((navigator.language || 'en').slice(0, 8));
    const wsUrl = `${wsProtocol}${window.location.host}/ws/miko-call?token=${encodeURIComponent(token)}&lang=${uiLang}`;
    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    ws.onmessage = (evt) => {
      if (cleanedUp) return;

      if (evt.data instanceof ArrayBuffer) {
        if (!playbackCtx) return;
        const view = new DataView(evt.data);
        const sampleCount = Math.floor(evt.data.byteLength / 2);
        if (sampleCount <= 0) return;

        const floatData = new Float32Array(sampleCount);
        for (let i = 0; i < sampleCount; i++) {
          floatData[i] = view.getInt16(i * 2, true) / 32768;
        }

        const audioBuffer = playbackCtx.createBuffer(1, sampleCount, 24000);
        audioBuffer.getChannelData(0).set(floatData);

        const pitch = currentLang === 'en' ? pitchEn : pitchOther;
        const src = playbackCtx.createBufferSource();
        src.buffer = audioBuffer;
        src.playbackRate.value = pitch;
        src.connect(playbackCtx.destination);

        const nowTime = playbackCtx.currentTime;
        const startAt = Math.max(nowTime, nextStartTime);
        src.start(startAt);
        nextStartTime = startAt + audioBuffer.duration / pitch;

        activeSources.add(src);
        src.onended = () => {
          activeSources.delete(src);
          try {
            src.disconnect();
          } catch {
            // ignore
          }
        };
        return;
      }

      if (typeof evt.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(evt.data) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'ready') {
        isReady = true;
        if (typeof msg.pitchEn === 'number' && Number.isFinite(msg.pitchEn)) {
          pitchEn = msg.pitchEn;
        }
        if (typeof msg.pitchOther === 'number' && Number.isFinite(msg.pitchOther)) {
          pitchOther = msg.pitchOther;
        }
        const remainingSeconds =
          typeof msg.remainingSeconds === 'number' && Number.isFinite(msg.remainingSeconds)
            ? msg.remainingSeconds
            : 0;
        callbacks.onReady?.({ remainingSeconds, pitchEn, pitchOther });
        callbacks.onStateChange?.('listening');
        return;
      }

      if (type === 'lang') {
        if (typeof msg.lang === 'string' && msg.lang.trim()) {
          currentLang = msg.lang.trim().toLowerCase();
          callbacks.onLangChange?.(currentLang);
        }
        return;
      }

      if (type === 'UserStartedSpeaking') {
        stopAllPlayback();
        callbacks.onStateChange?.('listening');
        return;
      }

      if (type === 'AgentThinking') {
        callbacks.onStateChange?.('thinking');
        return;
      }

      if (type === 'AgentStartedSpeaking') {
        callbacks.onStateChange?.('speaking');
        return;
      }

      if (type === 'AgentAudioDone') {
        callbacks.onStateChange?.('listening');
        return;
      }

      if (type === 'ConversationText') {
        const role = msg.role === 'user' ? 'user' : 'assistant';
        const content = typeof msg.content === 'string' ? msg.content.trim() : '';
        if (content) {
          captionSeq += 1;
          callbacks.onCaption?.({ id: `cap-${captionSeq}`, role, content });
        }
        return;
      }

      if (type === 'ended') {
        const reason = typeof msg.reason === 'string' ? msg.reason : 'closed';
        const validReason: MikoCallEndReason =
          reason === 'hangup' ||
          reason === 'limit' ||
          reason === 'silence' ||
          reason === 'busy' ||
          reason === 'disabled' ||
          reason === 'unavailable' ||
          reason === 'error'
            ? reason
            : 'closed';
        reportEnd(validReason);
      }
    };

    ws.onerror = () => {
      if (!endReported) {
        reportEnd('error');
      }
    };

    ws.onclose = (closeEvt) => {
      if (!endReported) {
        reportEnd(closeEvt.code === 4001 || closeEvt.code === 4003 ? 'error' : 'closed');
      }
    };

    return {
      setMuted: (muted: boolean) => {
        isMuted = muted;
      },
      hangup: () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'hangup' }));
          } catch {
            // ignore
          }
        }
        reportEnd('hangup');
      },
      destroy: cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}
