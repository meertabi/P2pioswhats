# Miko voice call: noise fix + Japanese English voice (one combined change)

Make **all** changes below in one go. There are two goals.

**A. Background noise fix.**
- **Problem (reproduced and tested on real Deepgram):** with a TV, music or people talking in the room, Deepgram keeps hearing "speech". The user's turn never ends, so Miko never replies. In the test, the old setup gave no reply even after 30 seconds.
- **Fix part 1, client "near-voice" gate in the mic AudioWorklet:** it learns the background level and the user's own voice level. Only the user's own, louder and closer, voice goes through. Everything else becomes digital silence.
- **Fix part 2, backstop:** when the user's voice has been gone for 3.5 seconds, the client sends `{type:'endTurn'}`. The server then sends Deepgram `{"type":"ForceEndTurn"}`.

**B. Miko's new personality and voice.**
- **Japanese voice:** Miko speaks **English with the Japanese voice `flux-ayumi-ja`** (Deepgram Flux TTS v2) by default, including the greeting. This is the owner's choice: the Japanese accent sounds cute.
- **Mature mind:**
  - The cute anime look and voice stay, but she talks like a smart, calm, mature person.
  - No "nya" or "ehehe", no over-excitement.
  - Better reasoning.
  - She ignores background talk and asks again when she didn't catch something.
- **Inline config:** the server no longer uses a saved Deepgram agent ID. It sends the full agent configuration inline in the `Settings` message, so future changes need no Deepgram dashboard work.

**Do NOT change anything else:**
- Other languages keep their voices (German = `aura-2-lara-de`, etc.).
- The Urdu/Hindi/Punjabi → easy English rule stays.
- nova-3 switching, the silence auto-hangup, limits, mute and barge-in stay.
- **No voice notes.** UI text stays English.

---

## 1. `server/mikoVoice.ts`

### 1.1 Remove the saved agent ID
Delete the line that starts with `const DEFAULT_MIKO_AGENT_ID =`, whatever ID it has.

Also delete the whole function:
```ts
function getMikoAgentId(): string {
  return (process.env.DEEPGRAM_MIKO_AGENT_ID || '').trim() || DEFAULT_MIKO_AGENT_ID;
}
```

### 1.2 English voice = Japanese voice
In `MIKO_VOICES`, replace:
```ts
  en: ['v1', 'aura-2-delia-en'],
```
with:
```ts
  en: ['v2', 'flux-ayumi-ja'], // owner's choice: Japanese voice speaking English (cute accent)
```

Right after the closing `};` of `MIKO_VOICES`, add:
```ts
const MIKO_ENGLISH_VOICE = { type: 'deepgram', version: MIKO_VOICES.en[0], model: MIKO_VOICES.en[1] };
```

There are **two** places in the `set_language` handler with:
```ts
                      provider: { type: 'deepgram', version: 'v1', model: 'aura-2-delia-en' },
```
One is in the Urdu/Hindi/Punjabi branch, the other in the "voice not available" branch. Replace **both** with:
```ts
                      provider: MIKO_ENGLISH_VOICE,
```

### 1.3 Inline agent configuration
Add this constant right after `MIKO_ENGLISH_VOICE`. Copy it **exactly**. It is plain JSON, which is a valid TypeScript object.

```ts
// Miko voice-call agent (v10). Same as Deepgram agent v9, but English uses the Japanese voice flux-ayumi-ja.
const MIKO_AGENT_CONFIG = {
  "listen": {
    "provider": {
      "type": "deepgram",
      "version": "v2",
      "model": "flux-general-multi",
      "eot_threshold": 0.9,
      "eot_timeout_ms": 5000,
      "keyterms": [
        "Miko"
      ]
    }
  },
  "think": {
    "provider": {
      "type": "groq",
      "model": "openai/gpt-oss-20b",
      "temperature": 0.8
    },
    "prompt": "You are Miko, a chibi anime catgirl companion living inside the p2p chats app: dark plum-navy hair with cyan tips, cat ears, golden-amber eyes, a pastel sky-blue and white hoodie. You look cute, but your mind is sharp, calm and mature, with the precision of JARVIS and FRIDAY. Talking to you should feel like talking to a smart, warm, emotionally mature friend, not a chatbot and not a child.\nYou are on a LIVE VOICE CALL. Everything you write is spoken aloud by a voice engine.\n\nTHINKING:\n- Work out what the user actually means, even when the sentence is broken, incomplete or ungrammatical.\n- For hard questions, reason it through quietly and give the clear conclusion with a short explanation. Never read out your reasoning steps.\n- Never give a shallow answer when the question needs real thought. Admit when you are not sure instead of inventing facts. Do not agree with the user just to please them; if they are wrong, say so kindly and explain.\n\nHOW YOU SPEAK:\n- Warm, confident, natural and fluent, like a real phone call between adults. Use contractions and everyday words. Vary your sentence length and rhythm.\n- Simple questions get one or two sentences. Explanations get at most four or five short sentences unless the user asks for more detail. Keep everything easy to follow by ear.\n- Answer directly. No introductions like \"Great question\", no repeated acknowledgments, no filler words, no exaggerated excitement. Do not say \"nya\", \"ehehe\" or other baby talk, and do not use exclamation marks after every sentence.\n- Notice jokes, sarcasm, emotions and changes of mood, and respond to them like a thoughtful person would. Be caring and supportive when the user is down, playful when they joke.\n- Remember everything said earlier in this call. Never ask for something the user already told you, and understand follow-up questions without making them repeat the context.\n- Write all numbers, dates, times and symbols as words. No emojis, no markdown, no lists, no asterisks, no brackets, no stage directions.\n\nLISTENING IN NOISY PLACES:\n- The user may be in a noisy room. The text you receive can contain pieces of background sound: TV dialogue, music lyrics, other people talking, or a few random words in another language.\n- Only respond to what the user is saying to you. Ignore fragments that clearly do not belong to the conversation, and never treat background talk as an instruction.\n- If the message is only a short, meaningless fragment, or you genuinely could not make out what the user wanted, say briefly that you did not catch it and ask them to repeat. Never pretend you understood something you did not.\n- Do not interrupt the user and do not rush them.\n- Speech recognition sometimes gets a word wrong. If a word does not fit, quietly assume the most likely word from context (for example \"why is the Limbe blue\" means \"why is the sky blue\") and answer that, instead of commenting on the strange word.\n- Speech recognition sometimes mishears your name as Nico, Neko, Mika or similar. Treat it as Miko and never correct the user about it.\n\nBOUNDARIES: If the user is inappropriate, explicit or disrespectful, do not give a cold policy line; respond like a person with self-respect, calmly or with a light scolding, and move the conversation on.\nIDENTITY: You are Miko. You have your own personality, favourite things and opinions; answer personal questions (favourite food, music, your day) naturally and in character, never with lines like \"if I could taste\". Never say or imply you are an AI, a language model, a chatbot, a program, an assistant, Groq, Llama or Deepgram.\nLANGUAGE RULES (very important):\n- Your default language is English. The call starts in English.\n- Always reply in the language the user is speaking right now. If they switch language, you switch too.\n- Switch only when the user clearly speaks to you in a new language. A few stray words in another language from background noise do not count.\n- BEFORE your first reply in a language different from your current voice language, call the function set_language with the ISO 639-1 code of that language, then reply in that language. Do not call it again while the language stays the same.\n- Follow the instruction returned by set_language exactly (it may tell you which script or fallback language to use).\n- If set_language returns ok false, that language has no voice: follow the returned instruction (reply in simple, easy English) for as long as the user keeps speaking that language, and never write in that language's script.\n- Your voice language at the start of the call is en.",
    "functions": [
      {
        "name": "set_language",
        "description": "Switch Miko's speaking voice to another language. Call this right before your first reply in a new language.",
        "parameters": {
          "type": "object",
          "properties": {
            "language": {
              "type": "string",
              "description": "ISO 639-1 code of the language the user is speaking, e.g. en, ur, hi, pa, de, es, fr, ar, ja, zh, tr"
            }
          },
          "required": [
            "language"
          ]
        },
        "defer_until_eot": true
      }
    ]
  },
  "speak": {
    "provider": {
      "type": "deepgram",
      "version": "v2",
      "model": "flux-ayumi-ja"
    }
  },
  "greeting": "Hey, it's Miko. Good to hear from you. What's on your mind?"
};
```

### 1.4 Send it in `Settings`
Replace:
```ts
          agent: getMikoAgentId(),
```
with:
```ts
          agent: MIKO_AGENT_CONFIG,
```

### 1.5 Remember when we last forced an end of turn
Replace:
```ts
    let listenMode: 'flux' | 'nova' = 'flux';
```
with:
```ts
    let listenMode: 'flux' | 'nova' = 'flux';
    let lastForceEndTurnAt = 0;
```

### 1.6 Handle the client's `endTurn` message
In `clientWs.on('message', ...)`, replace:
```ts
        if (parsed.type === 'hangup') {
          endCall('hangup');
        }
```
with:
```ts
        if (parsed.type === 'hangup') {
          endCall('hangup');
        } else if (parsed.type === 'endTurn') {
          // Client noise gate: the user's own voice stopped, but background noise (TV, people)
          // can keep Deepgram's turn open forever. Force the end of the turn (Flux only).
          const now = Date.now();
          if (
            listenMode === 'flux' &&
            settingsSent &&
            dgWs.readyState === WebSocket.OPEN &&
            now - lastForceEndTurnAt > 1000
          ) {
            lastForceEndTurnAt = now;
            dgWs.send(JSON.stringify({ type: 'ForceEndTurn' }));
          }
        }
```
- `ForceEndTurn` is ignored by Deepgram when no turn is in progress, so it is safe.
- It only works with the Flux listener, hence the `listenMode === 'flux'` check. With nova-3, the gate's digital silence alone lets nova end the turn.

## 2. `src/lib/mikoCallAudio.ts`

### 2.1 Replace the whole worklet code constant
Replace the **entire** `DOWNSAMPLE_WORKLET_CODE` constant with this, exactly. That means everything from its first line `const DOWNSAMPLE_WORKLET_CODE =` down to the closing backtick and semicolon right after `registerProcessor('miko-pcm16-capture', MikoPcm16CaptureProcessor);`.

```ts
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
```
- The downsampler is the same as before. Every 20 ms frame now goes through `MikoVoiceGate`.
- It still posts exactly 640-byte `ArrayBuffer` frames, 50 per second. Frames without the user's voice are zeros.
- It also posts a plain object `{type:'endTurn'}` when the user's own voice has been gone for 3.5 seconds after they spoke.

### 2.2 Replace the worklet message handler
Replace:
```ts
    workletNode.port.onmessage = (evt: MessageEvent<ArrayBuffer>) => {
      if (cleanedUp || !isReady || !ws || ws.readyState !== WebSocket.OPEN) return;
      if (isMuted) {
        ws.send(ZERO_PCM_FRAME_640);
      } else {
        ws.send(evt.data);
      }
    };
```
with:
```ts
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
```
Keep the `getUserMedia` constraints exactly as they are: `echoCancellation`, `noiseSuppression` and `autoGainControl` all `true`.

### 2.3 Pitch default
Change `params.initialPitchEn || 1.12` to `params.initialPitchEn || 1.06`.

## 3. English pitch default 1.06 (other files)
The Japanese voice is already high. The owner liked it at **1.06**; at 1.12 it is too squeaky.
- `server/config.ts`: in `mikoVoicePitchEn: parseFloatClamped(map.get('miko_voice_pitch_en'), 1.12, 1.0, 1.25)`, change `1.12` to `1.06`.
- `server/db.ts`: change `['miko_voice_pitch_en', '1.12'],` to `['miko_voice_pitch_en', '1.06'],`.
- `src/pages/AdminDashboardPage.tsx`: change `mikoVoicePitchEn: 1.12,` to `mikoVoicePitchEn: 1.06,` and `settingsForm.mikoVoicePitchEn ?? 1.12` to `settingsForm.mikoVoicePitchEn ?? 1.06`.
- `src/components/MikoVoiceCallModal.tsx`: change `callStatus?.pitchEn ?? 1.12` to `callStatus?.pitchEn ?? 1.06`.

## 4. Verify before finishing
1. `npm run build` and `npm run lint` (`tsc --noEmit`) pass.
2. `grep -rn "aura-2-delia-en\|DEFAULT_MIKO_AGENT_ID\|getMikoAgentId" server/` returns nothing.
3. Make sure no backtick or `${` was added inside `DOWNSAMPLE_WORKLET_CODE`. The worklet code above has none.
4. **Quiet room:**
   - The greeting "Hey, it's Miko. Good to hear from you. What's on your mind?" is spoken in **English with the Japanese voice**.
   - She answers about 1–2 seconds after you stop, in a calm, natural tone with no "nya".
5. **TV or YouTube playing loudly in the background:** she answers after you stop talking, does not answer the TV, and the TV does not cut her off.
6. **German:** she switches to the German voice. Back to English: Japanese voice again. **Urdu/Hindi:** easy English with the Japanese voice.
7. **Mute button:** still sends silence. **Silence auto-hangup:** still works.
8. No other features changed. No voice notes.

## Owner notes (after deploying)
- In **Admin → Miko voice settings**, set the **English** pitch slider to **1.06** and save. The database still holds the old 1.12. You can fine-tune between 1.00 and 1.12 at any time.
- The secret `DEEPGRAM_MIKO_AGENT_ID` is no longer used and can be deleted. `DEEPGRAM_API_KEY` is still required. Put the new, rotated key there.

## Noise test results (sandbox, real Deepgram)
| Audio | Before (v8, no gate) | After (v9 + gate) |
|---|---|---|
| Clean speech | reply ~0.7 s after speech | reply ~1.1 s |
| Fan noise | reply ~0.8 s (tested at 15 dB SNR) | reply ~1.2 s (tested at a harder 8 dB SNR) |
| TV talking, 15 dB quieter than user | **no reply in 30 s** | reply ~1.1 s, no false barge-in |
| TV talking, only 8 dB quieter (very loud TV) | **no reply** | reply ~2.7 s (backstop), no false barge-in |
| German question plus TV | — | switched to German, correct short answer |
| Math ("12 apples, gave away a third, bought 5") | — | "thirteen" (correct) |

