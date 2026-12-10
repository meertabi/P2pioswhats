# Miko voice call: stop the stutter (smooth continuous playback)

## Problem
During Miko voice calls (Android APK and Windows app, in English, Urdu and Hindi) Miko stops and starts in the middle of sentences ("hel... lo, i a... m Miko"). The previous "jitter buffer" fix made it worse.

## Root cause (measured on the live server)
1. Deepgram sends Miko's voice at **real-time pace** (a 29 s answer arrived over 29.6 s).
2. The client played it with `AudioBufferSourceNode.playbackRate = pitch` (1.06). `playbackRate` raises the pitch **and also plays 6 % faster**, so the client used up audio faster than the server sent it. On every long answer the queue ran dry.
3. Every time the queue ran dry, the jitter buffer then **paused for 0.4–1.0 s** to refill (growing each time). That turned small gaps into long stops, so it got worse.
4. Each 80 ms chunk was a separate BufferSource that the main thread scheduled, so 3D/UI work could delay it.
5. Separate server bug: Deepgram does not always send `AgentStartedSpeaking`, so the 30 s "silence" timer can **end the call while Miko is still talking** in a long answer (reproduced: the call ended with `silence` in the middle of a 30 s answer).

## Fix
- **ONE continuous AudioWorklet player** on the audio thread, with no per-chunk sources and no seams. The UI thread can no longer make her stutter.
- **Pitch without speed-up:** the worklet keeps pitch 1.06 by doing a WSOLA time-stretch and then resampling. Her voice sounds the same (same pitch, same `flux-ayumi-ja`, same speed 0.95), but it plays at exactly real time, so it never runs faster than the server sends it.
- A small start cushion (0.35 s). If the network really hiccups, it waits only 0.12 s (and grows slightly on a shaky network, max 0.6 s).
- The playback AudioContext uses the device's own sample rate (no forced 24 kHz).
- Server: the silence timer also counts Miko's audio, so long answers are not cut off.

**Do NOT change anything else.** Keep the voices, pitch 1.06, speed 0.95, the mic noise gate, the prompts and the UI exactly as they are. Only the 2 files below change.

## How to apply
For each step: find the **exact** text under FIND in the named file (it appears exactly once) and replace it with the text under REPLACE WITH. Apply the steps in order.


### Step 1 — `src/lib/mikoCallAudio.ts`
Add the new playback worklet code (a new constant placed right ABOVE `export interface MikoVoiceCallController {`).

FIND:
```ts
export interface MikoVoiceCallController {
```

REPLACE WITH:
```ts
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
```

### Step 2 — `src/lib/mikoCallAudio.ts`
Add the `playerNode` variable.

FIND:
```ts
  let playbackCtx: AudioContext | null = null;
  let wakeLockSentinel
```

REPLACE WITH:
```ts
  let playbackCtx: AudioContext | null = null;
  let playerNode: AudioWorkletNode | null = null;
  let wakeLockSentinel
```

### Step 3 — `src/lib/mikoCallAudio.ts`
Remove the old jitter-buffer variables.

FIND:
```ts
  const activeSources = new Set<AudioBufferSourceNode>();
  let nextStartTime = 0;
  let jitterLeadS = 0.4;
  let pendingAudio: Float32Array[] = [];
  let pendingSamples = 0;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let carryByte: number | null = null;
  let turnHadAudio = false;
  let captionSeq = 0;
```

REPLACE WITH:
```ts
  let carryByte: number | null = null;
  let captionSeq = 0;
```

### Step 4 — `src/lib/mikoCallAudio.ts`
Replace `stopAllPlayback` (barge-in now just clears the player).

FIND:
```ts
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
    pendingAudio = [];
    pendingSamples = 0;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    carryByte = null;
    turnHadAudio = false;
  };
```

REPLACE WITH:
```ts
  const stopAllPlayback = () => {
    playerNode?.port.postMessage({ type: 'clear' });
    carryByte = null;
  };
```

### Step 5 — `src/lib/mikoCallAudio.ts`
Replace the whole old playback block (`scheduleSamples`, `flushPendingAudio` and the jitter-buffer `enqueueAgentAudio`) with the worklet feeder.

FIND:
```ts
  const scheduleSamples = (samples: Float32Array, startAt: number): number => {
    if (!playbackCtx) return startAt;
    const pitch = currentPitch();
    const audioBuffer = playbackCtx.createBuffer(1, samples.length, 24000);
    audioBuffer.getChannelData(0).set(samples);
    const src = playbackCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.playbackRate.value = pitch;
    src.connect(playbackCtx.destination);
    src.start(startAt);
    activeSources.add(src);
    src.onended = () => {
      activeSources.delete(src);
      try {
        src.disconnect();
      } catch {
        // ignore
      }
    };
    return startAt + audioBuffer.duration / pitch;
  };

  const flushPendingAudio = () => {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    if (!playbackCtx || pendingSamples === 0) return;
    const merged = new Float32Array(pendingSamples);
    let offset = 0;
    for (const part of pendingAudio) {
      merged.set(part, offset);
      offset += part.length;
    }
    pendingAudio = [];
    pendingSamples = 0;
    const startAt = Math.max(playbackCtx.currentTime + 0.02, nextStartTime);
    nextStartTime = scheduleSamples(merged, startAt);
  };

  // Jitter buffer. Audio arrives from Deepgram at roughly real-time speed, but we play it slightly
  // faster (pitch > 1), and the phone's network/CPU can pause for a moment. Without a cushion the queue
  // runs dry mid-word and Miko stutters ("hel..lo i a..m mi..ko"). So at the start of every reply (and
  // after any underrun) we collect jitterLeadS seconds of audio first, then play it smoothly.
  const enqueueAgentAudio = (data: ArrayBuffer) => {
    if (!playbackCtx) return;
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

    const stillQueuedS = nextStartTime - playbackCtx.currentTime;
    if (pendingSamples === 0 && stillQueuedS > 0.005) {
      // Healthy: append right after the audio that is already scheduled.
      nextStartTime = scheduleSamples(samples, nextStartTime);
      turnHadAudio = true;
      return;
    }
    if (pendingSamples === 0 && turnHadAudio) {
      // The queue ran dry in the middle of a reply: use a bigger cushion for the rest of the call (max 1 s).
      jitterLeadS = Math.min(1.0, jitterLeadS + 0.15);
    }
    pendingAudio.push(samples);
    pendingSamples += count;
    turnHadAudio = true;
    if (pendingSamples / 24000 >= jitterLeadS) {
      flushPendingAudio();
    } else if (!pendingTimer) {
      // Very short replies may never reach the cushion size; play them shortly anyway.
      pendingTimer = setTimeout(flushPendingAudio, Math.round(jitterLeadS * 1000) + 150);
    }
  };
```

REPLACE WITH:
```ts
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
```

### Step 6 — `src/lib/mikoCallAudio.ts`
Disconnect the player in `cleanup`.

FIND:
```ts
    if (playbackCtx) {
      void playbackCtx.close().catch(() => {});
      playbackCtx = null;
    }
    if (wakeLockSentinel) {
```

REPLACE WITH:
```ts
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
```

### Step 7 — `src/lib/mikoCallAudio.ts`
Create the playback context at the device's own sample rate and start the player worklet.

FIND:
```ts
    // Create playback context right inside user gesture chain
    try {
      playbackCtx = new AudioContext({ sampleRate: 24000 });
    } catch {
      playbackCtx = new AudioContext();
    }
    if (playbackCtx.state === 'suspended') {
      await playbackCtx.resume().catch(() => {});
    }
```

REPLACE WITH:
```ts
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
```

### Step 8 — `src/lib/mikoCallAudio.ts`
Send the pitch to the player when the server says `ready`.

FIND:
```ts
        if (typeof msg.pitchOther === 'number' && Number.isFinite(msg.pitchOther)) {
          pitchOther = msg.pitchOther;
        }
```

REPLACE WITH:
```ts
        if (typeof msg.pitchOther === 'number' && Number.isFinite(msg.pitchOther)) {
          pitchOther = msg.pitchOther;
        }
        sendPitchToPlayer();
```

### Step 9 — `src/lib/mikoCallAudio.ts`
Send the pitch to the player when the language changes.

FIND:
```ts
          currentLang = msg.lang.trim().toLowerCase();
          callbacks.onLangChange?.(currentLang);
```

REPLACE WITH:
```ts
          currentLang = msg.lang.trim().toLowerCase();
          sendPitchToPlayer();
          callbacks.onLangChange?.(currentLang);
```

### Step 10 — `src/lib/mikoCallAudio.ts`
`AgentStartedSpeaking`: remove the old `turnHadAudio` line.

FIND:
```ts
      if (type === 'AgentStartedSpeaking') {
        turnHadAudio = false;
        callbacks
```

REPLACE WITH:
```ts
      if (type === 'AgentStartedSpeaking') {
        callbacks
```

### Step 11 — `src/lib/mikoCallAudio.ts`
`AgentAudioDone`: tell the player the reply is complete.

FIND:
```ts
        // All audio of this reply has arrived: play whatever is still waiting in the cushion.
        flushPendingAudio();
        turnHadAudio = false;
```

REPLACE WITH:
```ts
        // All audio of this reply has arrived: let the player finish it even if it is shorter than the cushion.
        playerNode?.port.postMessage({ type: 'flush' });
```

### Step 12 — `server/mikoVoice.ts`
Server: track Miko's own audio.

FIND:
```ts
    let lastUserActivityAt = Date.now();
```

REPLACE WITH:
```ts
    let lastUserActivityAt = Date.now();
    // Deepgram does not always send AgentStartedSpeaking, so "Miko is talking" is also tracked from her audio.
    let lastAgentAudioAt = 0;
```

### Step 13 — `server/mikoVoice.ts`
Server: remember when Miko's audio was last relayed.

FIND:
```ts
      if (isBinary) {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: true });
        }
        return;
      }
```

REPLACE WITH:
```ts
      if (isBinary) {
        lastAgentAudioAt = Date.now();
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: true });
        }
        return;
      }
```

### Step 14 — `server/mikoVoice.ts`
Server: silence timer counts from the later of user speech and Miko's audio.

FIND:
```ts
          if (!agentSpeaking && Date.now() - lastUserActivityAt >= silenceLimitMs) {
```

REPLACE WITH:
```ts
          // Silence = nobody talked: count from the later of the user's last words and Miko's last audio,
          // so a long answer from Miko no longer ends the call with "silence" while she is still speaking.
          if (!agentSpeaking && Date.now() - Math.max(lastUserActivityAt, lastAgentAudioAt) >= silenceLimitMs) {
```

## After applying, check
1. `npm run lint` (tsc) passes with no errors. In `src/lib/mikoCallAudio.ts` there must be **no** remaining uses of `scheduleSamples`, `flushPendingAudio`, `jitterLeadS`, `activeSources`, `nextStartTime`, `pendingAudio`, `pendingTimer` or `turnHadAudio`.
2. `PLAYER_WORKLET_CODE` is one template string. Do not add backticks or `${` inside it.
3. Start a Miko call: she greets, and long answers play smoothly with no stop-start. The pitch sounds the same as before. Interrupting her still stops her voice immediately. A long answer (over 30 s) is not cut off by the silence timer.
