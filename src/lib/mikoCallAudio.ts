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
class MikoVoiceGate {
  constructor(o = {}) {
    this.marginDb = o.marginDb ?? 9;          // how much louder than background the voice must be
    this.minDb = o.minDb ?? -50;              // never open below this absolute level (dBFS)
    this.openFrames = o.openFrames ?? 3;      // 30 ms of voice needed to open
    this.hangFrames = o.hangFrames ?? 45;     // keep open 450 ms after the last voiced frame
    this.prerollFrames = o.prerollFrames ?? 20; // 200 ms of audio before opening is also sent
    this.endTurnMs = o.endTurnMs ?? 3500;     // closed this long after real speech -> endTurn
    this.minSpeechMs = o.minSpeechMs ?? 250;  // ignore blips shorter than this
    this.nearDb = o.nearDb ?? 10;             // voice must be within this many dB of the user's own level
    this.strongDb = o.strongDb ?? 5;          // "clearly the user" level used for end-of-turn decisions
    this.maxWeakMs = o.maxWeakMs ?? 1200;     // close if only weak (background-level) sound for this long
    this.sinceStrongMs = 0; this.strongRun = 0; this.strongFrames = o.strongFrames ?? 6;
    this.userLv = new Float32Array(400); this.ui = 0; this.uCount = 0; this.userDb = -200; // learned user voice level
    this.hist = new Float32Array(300);        // 3 s of smoothed frame levels
    this.hi = 0; this.histFilled = false;
    this.floorDb = -70; this.smooth = -90;
    this.voicedRun = 0; this.hang = 0; this.open = false;
    this.preroll = []; this.speechMs = 0; this.closedMs = 0; this.n = 0;
    // voice-band filter: 2nd-order high-pass 250 Hz + low-pass 3800 Hz (RBJ biquads @16 kHz)
    this.hp = MikoVoiceGate.biquad('hp', 250); this.lp = MikoVoiceGate.biquad('lp', 3800);
    this.zero = new Int16Array(160);
  }
  static biquad(kind, f0, sr = 16000, q = 0.7071) {
    const w = 2 * Math.PI * f0 / sr, c = Math.cos(w), a = Math.sin(w) / (2 * q);
    let b0, b1, b2;
    if (kind === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
    else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
    const a0 = 1 + a;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: -2 * c / a0, a2: (1 - a) / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
  }
  static run(f, x) {
    const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
    f.x2 = f.x1; f.x1 = x; f.y2 = f.y1; f.y1 = y; return y;
  }
  reset() { this.open = false; this.hang = 0; this.voicedRun = 0; this.preroll = []; this.speechMs = 0; this.closedMs = 0; }
  push(frame) {
    const out = [];
    const pcm = new Int16Array(160);
    let e = 0;
    for (let i = 0; i < 160; i++) {
      const s = frame[i];
      pcm[i] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
      const v = MikoVoiceGate.run(this.lp, MikoVoiceGate.run(this.hp, s));
      e += v * v;
    }
    const db = 10 * Math.log10(e / 160 + 1e-12);
    this.smooth = this.smooth < -80 ? db : this.smooth * 0.6 + db * 0.4;
    // background level = 10th percentile of the last 3 s
    if (!this.histFilled) { this.hist.fill(this.smooth); this.histFilled = true; }
    this.hist[this.hi] = this.smooth; this.hi = (this.hi + 1) % this.hist.length;
    if (++this.n % 10 === 0) {
      const s = Array.from(this.hist).sort((a, b) => a - b);
      this.floorDb = s[Math.floor(s.length * 0.1)];
    }
    // "near" voice: loud relative to the background AND close to the user's own learned voice level.
    // A TV or people in the room are quieter than the user speaking into the phone, so they stay out.
    const voiced = db > this.floorDb + this.marginDb && db > this.minDb && db > this.userDb - this.nearDb;
    // learn the user's level only from frames that already sound like the user (strong), so a TV
    // that keeps leaking through can never drag the learned level down to its own loudness
    if (voiced && (this.uCount < 30 || db > this.userDb - this.strongDb)) {
      this.userLv[this.ui] = db; this.ui = (this.ui + 1) % this.userLv.length;
      if (this.uCount < this.userLv.length) this.uCount++;
      if (this.n % 10 === 0 && this.uCount >= 30) {
        const u = Array.from(this.userLv.subarray(0, this.uCount)).sort((a, b) => a - b);
        this.userDb = u[Math.floor(u.length * 0.8)];
      }
    }
    this.voicedRun = voiced ? this.voicedRun + 1 : 0;

    // strong = the user's own voice: near the learned user level for 60 ms in a row
    // (single loud TV syllables do not count)
    this.strongRun = voiced && (this.uCount < 30 || db > this.userDb - this.strongDb) ? this.strongRun + 1 : 0;
    const strong = this.strongRun >= this.strongFrames;
    if (strong) { this.speechMs += 10; this.sinceStrongMs = 0; } else this.sinceStrongMs += 10;
    // End of turn: the user's own (strong) voice has been gone for endTurnMs. This works even when
    // background sound keeps the gate half-open, which is exactly when Deepgram never ends the turn.
    if (this.speechMs >= this.minSpeechMs && this.sinceStrongMs >= this.endTurnMs) {
      out.push({ type: 'endTurn' }); this.speechMs = 0;
    }
    if (!this.open) {
      this.preroll.push(pcm);
      if (this.preroll.length > this.prerollFrames) this.preroll.shift();
      // Hysteresis: to OPEN, the sound must be the user's own strong voice (once their level is known);
      // to STAY open, "near" voice is enough. A TV rarely produces 60 ms at the user's loudness.
      if (this.uCount >= 30 ? strong : this.voicedRun >= this.openFrames) {
        this.open = true; this.hang = this.hangFrames; this.closedMs = 0;
        for (const p of this.preroll) out.push({ type: 'audio', pcm: p }); // send the word onset too
        this.preroll = [];
        return out;
      }
      out.push({ type: 'audio', pcm: this.zero });
      this.closedMs += 10;
      return out;
    }
    // open
    this.hang = voiced ? this.hangFrames : this.hang - 1;
    out.push({ type: 'audio', pcm });
    if (this.hang <= 0 || (this.uCount >= 30 && this.sinceStrongMs >= this.maxWeakMs)) { this.open = false; this.closedMs = 0; this.preroll = []; }
    return out;
  }
}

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
    // background-noise gate (Miko must not keep listening to TV / people / fans forever)
    this.gate = new MikoVoiceGate();
    this.half = new Float32Array(160);
    this.outBuf = new Int16Array(320);
    this.outPos = 0;
  }

  emitPcm(pcm) {
    for (let i = 0; i < pcm.length; i++) {
      this.outBuf[this.outPos++] = pcm[i];
      if (this.outPos === 320) {
        const buf = this.outBuf.buffer;
        this.port.postMessage(buf, [buf]);
        this.outBuf = new Int16Array(320);
        this.outPos = 0;
      }
    }
  }

  gateFrame(frameBuffer) {
    const s = new Int16Array(frameBuffer);
    for (let h = 0; h < 2; h++) {
      for (let i = 0; i < 160; i++) this.half[i] = s[h * 160 + i] / 32768;
      const actions = this.gate.push(this.half);
      for (const a of actions) {
        if (a.type === 'audio') this.emitPcm(a.pcm);
        else if (a.type === 'endTurn') this.port.postMessage({ type: 'endTurn' });
      }
    }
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
        this.gateFrame(this.frameBuffer);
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

const PLAYER_WORKLET_CODE = `
// Miko playback worklet: one continuous player (no per-chunk seams) that raises the pitch WITHOUT
// speeding the voice up. Deepgram sends the voice at real-time pace, so playing it faster than 1x
// (old playbackRate = pitch) always ran the queue dry and made Miko stop-start mid sentence.
// Pipeline: 24 kHz input -> WSOLA time-stretch by pitch -> resample by pitch to the device rate.
class MikoPlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.IN_RATE = 24000;
    this.RING = 1 << 21; // ~87 s of 24 kHz audio
    this.MASK = this.RING - 1;
    this.ring = new Float32Array(this.RING);
    this.wr = 0; // absolute write index (samples)
    // WSOLA
    this.L = 768; // 32 ms frame
    this.HS = 384; // synthesis hop (50 % overlap)
    this.TOL = 144; // +-6 ms search
    this.win = new Float32Array(this.L);
    for (let i = 0; i < this.L; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.L);
    this.ola = new Float32Array(this.L);
    // stretched stream waiting to be resampled
    this.sCap = 8192;
    this.sBuf = new Float32Array(this.sCap);
    this.sLen = 0;
    this.sPos = 0; // fractional read position inside sBuf
    this.pitch = 1;
    this.prebufferS = 0.35;
    this.rebufferS = 0.12;
    this.flushed = false;
    this.idleBlocks = 0;
    this.resetStream();
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d instanceof Float32Array) {
        this.push(d);
      } else if (d && d.type === 'pitch') {
        const p = Number(d.value);
        if (Number.isFinite(p) && p >= 0.5 && p <= 2) this.pitch = p;
      } else if (d && d.type === 'clear') {
        this.wr = 0;
        this.resetStream();
      } else if (d && d.type === 'flush') {
        this.flushed = true;
      }
    };
  }

  resetStream() {
    this.rd = this.wr; // nominal analysis position (float, absolute)
    this.prevStart = -1; // actual start of the previous WSOLA frame (absolute), -1 = none
    this.ola.fill(0);
    this.sLen = 0;
    this.sPos = 0;
    this.playing = false;
    this.needS = this.prebufferS;
    this.flushed = false;
    this.idleBlocks = 0;
    this.underrunPending = false;
  }

  push(f32) {
    let n = f32.length;
    let src = 0;
    if (n > this.RING) {
      src = n - this.RING;
      n = this.RING;
    }
    for (let i = 0; i < n; i++) this.ring[(this.wr + i) & this.MASK] = f32[src + i];
    this.wr += n;
    if (this.underrunPending) {
      // audio kept coming after the queue ran dry = shaky network: keep a slightly bigger cushion (max 0.6 s)
      this.underrunPending = false;
      this.prebufferS = Math.min(0.6, this.prebufferS + 0.1);
      this.rebufferS = Math.min(0.4, this.rebufferS + 0.07);
      this.needS = Math.max(this.needS, this.rebufferS);
    }
    this.flushed = false;
    this.idleBlocks = 0;
  }

  available() {
    return this.wr - Math.floor(this.rd);
  }

  at(abs) {
    if (abs < 0 || abs >= this.wr) return 0;
    return this.ring[abs & this.MASK];
  }

  // Produce one WSOLA frame (HS stretched samples). Returns false if input is not there yet.
  makeFrame() {
    const L = this.L;
    const HS = this.HS;
    const TOL = this.TOL;
    const ha = HS / this.pitch; // analysis hop: stretch by pitch
    let start;
    if (this.prevStart < 0) {
      start = Math.floor(this.rd);
      if (start + L > this.wr && !this.flushed) return false;
    } else {
      const nominal = Math.floor(this.rd + ha);
      const tmpl = this.prevStart + HS; // natural continuation of the previous frame
      const need = Math.max(nominal + TOL + L, tmpl + L);
      if (need > this.wr && !this.flushed) return false;
      // coarse search (step 2, every 2nd sample over the first half frame), then refine +-1
      const lo = Math.max(nominal - TOL, this.prevStart + 1);
      const hi = nominal + TOL;
      const M = L >> 1;
      let best = nominal;
      let bestScore = -Infinity;
      for (let k = lo; k <= hi; k += 2) {
        let c = 0;
        let e = 1e-9;
        for (let i = 0; i < M; i += 2) {
          const a = this.at(k + i);
          c += a * this.at(tmpl + i);
          e += a * a;
        }
        const s = c / Math.sqrt(e);
        if (s > bestScore) {
          bestScore = s;
          best = k;
        }
      }
      for (let k = best - 1; k <= best + 1; k += 2) {
        if (k < lo || k > hi) continue;
        let c = 0;
        let e = 1e-9;
        for (let i = 0; i < M; i += 2) {
          const a = this.at(k + i);
          c += a * this.at(tmpl + i);
          e += a * a;
        }
        const s = c / Math.sqrt(e);
        if (s > bestScore) {
          bestScore = s;
          best = k;
        }
      }
      start = best;
      this.rd += ha;
    }
    // overlap-add
    const ola = this.ola;
    const win = this.win;
    for (let i = 0; i < L; i++) ola[i] += this.at(start + i) * win[i];
    this.prevStart = start;
    // first HS samples are final
    if (this.sLen + HS > this.sCap) this.compactS();
    for (let i = 0; i < HS; i++) this.sBuf[this.sLen + i] = ola[i];
    this.sLen += HS;
    ola.copyWithin(0, HS);
    ola.fill(0, L - HS);
    return true;
  }

  compactS() {
    const keep = Math.floor(this.sPos) - 1; // keep one sample before the read position (cubic needs it)
    if (keep <= 0) return;
    this.sBuf.copyWithin(0, keep, this.sLen);
    this.sLen -= keep;
    this.sPos -= keep;
  }

  sAt(i) {
    return i >= 0 && i < this.sLen ? this.sBuf[i] : 0;
  }

  // Reply finished: nothing more is coming and every input sample (incl. the overlap tail) was rendered.
  inputDone() {
    return this.flushed && this.prevStart >= 0 && this.rd >= this.wr + this.HS;
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;
    const n = out.length;
    const step = (this.pitch * this.IN_RATE) / sampleRate;

    if (!this.playing) {
      const have = this.available() / this.IN_RATE;
      if (have > 0 && (have >= this.needS || this.flushed)) {
        this.playing = true;
        this.idleBlocks = 0;
      } else if (this.flushed && have <= 0) {
        // the reply ended exactly when the queue ran dry
        if (this.prevStart >= 0) this.resetStream();
        out.fill(0);
        return true;
      } else {
        // a reply that ends below the cushion and never gets a flush still plays after ~0.4 s
        if (have > 0) {
          this.idleBlocks++;
          if (this.idleBlocks * n > 0.4 * sampleRate) this.flushed = true;
        }
        out.fill(0);
        return true;
      }
    }

    for (let j = 0; j < n; j++) {
      while (this.sPos + 3 >= this.sLen && !this.inputDone()) {
        if (!this.makeFrame()) break;
      }
      if (this.sPos + 3 >= this.sLen) {
        for (let k = j; k < n; k++) out[k] = 0;
        if (this.inputDone()) {
          // end of the reply: go idle, next audio starts a fresh stream
          this.resetStream();
          this.port.postMessage({ type: 'drained' });
        } else {
          // underrun in the middle of a reply (network hiccup): wait for a small cushion
          this.playing = false;
          this.needS = this.rebufferS;
          this.underrunPending = true;
          this.port.postMessage({ type: 'underrun' });
        }
        return true;
      }
      const i = Math.floor(this.sPos);
      const t = this.sPos - i;
      const y0 = this.sAt(i - 1);
      const y1 = this.sAt(i);
      const y2 = this.sAt(i + 1);
      const y3 = this.sAt(i + 2);
      // Catmull-Rom
      out[j] =
        y1 +
        0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
      this.sPos += step;
    }
    return true;
  }
}
registerProcessor('miko-player', MikoPlayerProcessor);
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

  let pitchEn = params.initialPitchEn || 1.06;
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
  let playerNode: AudioWorkletNode | null = null;
  let wakeLockSentinel: WakeLockSentinel | null = null;
  let ws: WebSocket | null = null;

  let carryByte: number | null = null;
  let captionSeq = 0;

  const stopAllPlayback = () => {
    playerNode?.port.postMessage({ type: 'clear' });
    carryByte = null;
  };

  // Languages spoken with the Japanese voice use the "English" pitch slider.
  const AYUMI_VOICE_LANGS = new Set(['en', 'ur', 'hi', 'pa', 'ja']);
  const currentPitch = () => (AYUMI_VOICE_LANGS.has(currentLang) ? pitchEn : pitchOther);

  const sendPitchToPlayer = () => {
    playerNode?.port.postMessage({ type: 'pitch', value: currentPitch() });
  };

  // All of Miko's audio goes into ONE continuous AudioWorklet player (see PLAYER_WORKLET_CODE).
  // It raises the pitch without speeding the voice up, so it never plays faster than Deepgram sends
  // and the queue no longer runs dry mid sentence. It runs on the audio thread, so UI work
  // (3D buddy, chat list) can't make the voice stutter.
  const enqueueAgentAudio = (data: ArrayBuffer) => {
    if (!playerNode) return;
    let bytes = new Uint8Array(data);
    if (carryByte !== null) {
      const joined = new Uint8Array(bytes.length + 1);
      joined[0] = carryByte;
      joined.set(bytes, 1);
      bytes = joined;
      carryByte = null;
    }
    if (bytes.length % 2 === 1) {
      carryByte = bytes[bytes.length - 1];
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    const count = bytes.length >> 1;
    if (count === 0) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const samples = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      samples[i] = view.getInt16(i * 2, true) / 32768;
    }
    playerNode.port.postMessage(samples, [samples.buffer]);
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
    if (playerNode) {
      try {
        playerNode.port.onmessage = null;
        playerNode.disconnect();
      } catch {
        // ignore
      }
      playerNode = null;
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

    // Create playback context right inside user gesture chain. Use the device's own sample rate
    // (forcing 24 kHz makes Android/Windows resample every block); the player worklet converts 24 kHz itself.
    playbackCtx = new AudioContext({ latencyHint: 'playback' });
    if (playbackCtx.state === 'suspended') {
      await playbackCtx.resume().catch(() => {});
    }
    const playerBlob = new Blob([PLAYER_WORKLET_CODE], { type: 'application/javascript' });
    const playerUrl = URL.createObjectURL(playerBlob);
    try {
      await playbackCtx.audioWorklet.addModule(playerUrl);
    } finally {
      URL.revokeObjectURL(playerUrl);
    }
    if (cleanedUp || !playbackCtx) {
      cleanup();
      return {
        setMuted: () => {},
        hangup: () => {},
        destroy: cleanup,
      };
    }
    playerNode = new AudioWorkletNode(playbackCtx, 'miko-player', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    playerNode.connect(playbackCtx.destination);
    playerNode.port.onmessage = (evt: MessageEvent<{ type?: string }>) => {
      if (evt.data?.type === 'underrun') {
        console.debug('[miko-call] playback waited for network audio');
      }
    };
    sendPitchToPlayer();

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

    workletNode.port.onmessage = (evt: MessageEvent<ArrayBuffer | { type?: string }>) => {
      if (cleanedUp || !isReady || !ws || ws.readyState !== WebSocket.OPEN) return;
      const data = evt.data;
      if (data instanceof ArrayBuffer) {
        ws.send(isMuted ? ZERO_PCM_FRAME_640 : data);
        return;
      }
      if (data && data.type === 'endTurn' && !isMuted) {
        ws.send(JSON.stringify({ type: 'endTurn' }));
      }
    };

    micSource.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(micCtx.destination);

    // Connect WebSocket via relative host only
    const wsProtocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    const uiLang = encodeURIComponent((navigator.language || 'en').slice(0, 8));
    let userTz = '';
    try {
      userTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      userTz = '';
    }
    const wsUrl = `${wsProtocol}${window.location.host}/ws/miko-call?token=${encodeURIComponent(token)}&lang=${uiLang}&tz=${encodeURIComponent(userTz)}`;
    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    ws.onmessage = (evt) => {
      if (cleanedUp) return;

      if (evt.data instanceof ArrayBuffer) {
        enqueueAgentAudio(evt.data);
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
        sendPitchToPlayer();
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
          sendPitchToPlayer();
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
        // All audio of this reply has arrived: let the player finish it even if it is shorter than the cushion.
        playerNode?.port.postMessage({ type: 'flush' });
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
