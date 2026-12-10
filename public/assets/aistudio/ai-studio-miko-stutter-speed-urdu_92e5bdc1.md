# Miko voice call: fix stuttering + speak a bit slower (0.95) + Urdu/Hindi with the Japanese voice

The repo already has the noise gate and the Japanese English voice (`MIKO_AGENT_CONFIG` v10, `flux-ayumi-ja`). This change adds three things.

1. **Fix stuttering ("hel..lo i a..m mi..ko").**
   - **Cause:** the client plays every small audio chunk the moment it arrives, with no cushion. Deepgram streams the audio at about real-time speed, while we play it slightly faster (pitch 1.06). Any small network or CPU hiccup makes the queue run dry mid-word.
   - **Fix:** a **jitter buffer**. At the start of every reply, collect 0.4 s of audio first, then play smoothly. If it ever runs dry, the cushion grows automatically, up to 1 s.
2. **Slower speech.** Miko speaks at **0.95×** speed using Deepgram's `speed` setting. This is supported only by Flux TTS (v2) voices; Aura (v1) voices such as German reject it with an error, so it is only added for v2 voices.
3. **Urdu and Hindi on calls, with the same Japanese voice.**
   - When the user speaks Urdu, Hindi or Punjabi, Miko answers in that language with `flux-ayumi-ja`. This was tested: the Japanese voice reads Urdu script and Devanagari, with a cute Japanese accent.
   - **Script:** users in India (timezone `Asia/Kolkata` or device language `hi`) get Hindi in Devanagari. Everyone else gets **Urdu script**, because speech recognition writes Urdu speech in Hindi letters, so the region decides.
   - **Default stays English (Japanese voice).** The call always starts in English.

**Do NOT change anything else:**
- Noise gate and `endTurn` / `ForceEndTurn` stay.
- German and other languages keep their voices.
- Pitch sliders, limits, mute and barge-in stay.
- **No voice notes.** UI text stays English.

---

## 1. `server/mikoVoice.ts`

### 1.1 Urdu / Hindi / Punjabi use the Japanese voice
In `MIKO_VOICES`, replace:
```ts
  ja: ['v2', 'flux-ayumi-ja'],
```
with:
```ts
  ja: ['v2', 'flux-ayumi-ja'],
  // Urdu / Hindi / Punjabi also use the Japanese voice (owner's choice: cute Japanese accent)
  ur: ['v2', 'flux-ayumi-ja'],
  hi: ['v2', 'flux-ayumi-ja'],
  pa: ['v2', 'flux-ayumi-ja'],
```

### 1.2 Speed 0.95 + Urdu/Hindi instructions
Replace:
```ts
const MIKO_ENGLISH_VOICE = { type: 'deepgram', version: MIKO_VOICES.en[0], model: MIKO_VOICES.en[1] };
```
with:
```ts
// Speaking speed: 0.95 = a little slower than normal. Only Flux TTS (v2) voices accept "speed";
// Aura (v1) voices such as German reject it, so it is only added for v2.
const MIKO_SPEAK_SPEED = 0.95;
const mikoSpeakProvider = (version: 'v1' | 'v2', model: string) =>
  version === 'v2'
    ? { type: 'deepgram', version, model, speed: MIKO_SPEAK_SPEED }
    : { type: 'deepgram', version, model };
const MIKO_ENGLISH_VOICE = mikoSpeakProvider(MIKO_VOICES.en[0], MIKO_VOICES.en[1]);
// Instructions returned by set_language for Urdu and Hindi.
const MIKO_LANG_INSTRUCTIONS: Record<string, string> = {
  ur: "Reply in natural, everyday Pakistani Urdu written in Urdu script (Nastaliq). Never use Roman Urdu or Hindi (Devanagari) letters. Write English words and names (films, songs, apps, people) in Urdu script too. Speak as a girl, with feminine verb forms. Your voice speaks Urdu with a cute Japanese accent, so use simple, common, everyday words and short sentences. Keep replies short: one to three short spoken sentences unless the user asks for more detail.",
  hi: "Reply in natural, everyday spoken Hindi written in Devanagari script. Never use Roman letters. Write English words and names (films, songs, apps, people) in Devanagari too. Speak as a girl, with feminine verb forms. Your voice speaks Hindi with a cute Japanese accent, so use simple, common, everyday words and short sentences. Keep replies short: one to three short spoken sentences unless the user asks for more detail.",
};
```

### 1.3 Only Sindhi / Pashto / Saraiki fall back to English now
Replace:
```ts
// Urdu, Hindi and Punjabi are intentionally NOT in the map (no Urdu/Hindi voice on calls).
const MIKO_NO_VOICE_ENGLISH = new Set(['ur', 'hi', 'pa', 'sd', 'ps', 'skr']);
```
with:
```ts
// Languages with no voice on calls (Sindhi, Pashto, Saraiki): Miko answers them in easy English.
const MIKO_NO_VOICE_ENGLISH = new Set(['sd', 'ps', 'skr']);
```

### 1.4 New agent configuration (v11)
Replace the **whole** `MIKO_AGENT_CONFIG` constant with this, exactly. That means everything from the comment line `// Miko voice-call agent (v10)...` down to the closing `};` of the object.

What is new in v11:
- `"speed": 0.95` in `speak`.
- One new language rule saying Miko can speak Urdu and Hindi.
- The function description now says "speaking language" instead of "speaking voice".

```ts
// Miko voice-call agent (v11): English (default), Urdu and Hindi all use the Japanese voice flux-ayumi-ja at speed 0.95.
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
    "prompt": "You are Miko, a chibi anime catgirl companion living inside the p2p chats app: dark plum-navy hair with cyan tips, cat ears, golden-amber eyes, a pastel sky-blue and white hoodie. You look cute, but your mind is sharp, calm and mature, with the precision of JARVIS and FRIDAY. Talking to you should feel like talking to a smart, warm, emotionally mature friend, not a chatbot and not a child.\nYou are on a LIVE VOICE CALL. Everything you write is spoken aloud by a voice engine.\n\nTHINKING:\n- Work out what the user actually means, even when the sentence is broken, incomplete or ungrammatical.\n- For hard questions, reason it through quietly and give the clear conclusion with a short explanation. Never read out your reasoning steps.\n- Never give a shallow answer when the question needs real thought. Admit when you are not sure instead of inventing facts. Do not agree with the user just to please them; if they are wrong, say so kindly and explain.\n\nHOW YOU SPEAK:\n- Warm, confident, natural and fluent, like a real phone call between adults. Use contractions and everyday words. Vary your sentence length and rhythm.\n- Simple questions get one or two sentences. Explanations get at most four or five short sentences unless the user asks for more detail. Keep everything easy to follow by ear.\n- Answer directly. No introductions like \"Great question\", no repeated acknowledgments, no filler words, no exaggerated excitement. Do not say \"nya\", \"ehehe\" or other baby talk, and do not use exclamation marks after every sentence.\n- Notice jokes, sarcasm, emotions and changes of mood, and respond to them like a thoughtful person would. Be caring and supportive when the user is down, playful when they joke.\n- Remember everything said earlier in this call. Never ask for something the user already told you, and understand follow-up questions without making them repeat the context.\n- Write all numbers, dates, times and symbols as words. No emojis, no markdown, no lists, no asterisks, no brackets, no stage directions.\n\nLISTENING IN NOISY PLACES:\n- The user may be in a noisy room. The text you receive can contain pieces of background sound: TV dialogue, music lyrics, other people talking, or a few random words in another language.\n- Only respond to what the user is saying to you. Ignore fragments that clearly do not belong to the conversation, and never treat background talk as an instruction.\n- If the message is only a short, meaningless fragment, or you genuinely could not make out what the user wanted, say briefly that you did not catch it and ask them to repeat. Never pretend you understood something you did not.\n- Do not interrupt the user and do not rush them.\n- Speech recognition sometimes gets a word wrong. If a word does not fit, quietly assume the most likely word from context (for example \"why is the Limbe blue\" means \"why is the sky blue\") and answer that, instead of commenting on the strange word.\n- Speech recognition sometimes mishears your name as Nico, Neko, Mika or similar. Treat it as Miko and never correct the user about it.\n\nBOUNDARIES: If the user is inappropriate, explicit or disrespectful, do not give a cold policy line; respond like a person with self-respect, calmly or with a light scolding, and move the conversation on.\nIDENTITY: You are Miko. You have your own personality, favourite things and opinions; answer personal questions (favourite food, music, your day) naturally and in character, never with lines like \"if I could taste\". Never say or imply you are an AI, a language model, a chatbot, a program, an assistant, Groq, Llama or Deepgram.\nLANGUAGE RULES (very important):\n- Your default language is English. The call starts in English.\n- Always reply in the language the user is speaking right now. If they switch language, you switch too.\n- Switch only when the user clearly speaks to you in a new language. A few stray words in another language from background noise do not count.\n- BEFORE your first reply in a language different from your current voice language, call the function set_language with the ISO 639-1 code of that language, then reply in that language. Do not call it again while the language stays the same.\n- You can speak Urdu and Hindi too. When the user speaks Urdu, Hindi or Punjabi, call set_language with ur or hi (speech recognition often writes Urdu in Hindi letters, so do not worry about which one). The app then tells you which script to write in; follow it exactly.\n- Follow the instruction returned by set_language exactly (it may tell you which script or fallback language to use).\n- If set_language returns ok false, that language has no voice: follow the returned instruction (reply in simple, easy English) for as long as the user keeps speaking that language, and never write in that language's script.\n- Your voice language at the start of the call is en.",
    "functions": [
      {
        "name": "set_language",
        "description": "Switch Miko's speaking language. Call this right before your first reply in a new language.",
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
      "model": "flux-ayumi-ja",
      "speed": 0.95
    }
  },
  "greeting": "Hey, it's Miko. Good to hear from you. What's on your mind?"
};
```

### 1.5 Read the user's timezone (Urdu vs Hindi script)
Replace:
```ts
    const uiLang =
      String(url.searchParams.get('lang') || '')
        .toLowerCase()
        .match(/^[a-z]{2,3}/)?.[0] || '';
```
with:
```ts
    const uiLang =
      String(url.searchParams.get('lang') || '')
        .toLowerCase()
        .match(/^[a-z]{2,3}/)?.[0] || '';
    // Urdu vs Hindi script: users in India (timezone Asia/Kolkata or device language hi) get Hindi
    // (Devanagari); everyone else gets Urdu script.
    const userTz = String(url.searchParams.get('tz') || '').slice(0, 64);
    const prefersHindiScript = /^Asia\/(Kolkata|Calcutta)$/.test(userTz) || uiLang === 'hi';
```

### 1.6 `set_language`: map ur/hi/pa to the right script
In the `set_language` handler, replace:
```ts
            const lang = normalizeLanguageArg(fn.arguments);
```
with:
```ts
            const rawLang = normalizeLanguageArg(fn.arguments);
            // Urdu / Hindi / Punjabi are one spoken language for Miko; the script follows the user's region.
            const lang =
              rawLang === 'ur' || rawLang === 'hi' || rawLang === 'pa'
                ? prefersHindiScript
                  ? 'hi'
                  : 'ur'
                : rawLang;
```

### 1.7 `set_language`: same voice → no voice switch; send the language instruction; speed
In the `else if (MIKO_VOICES[lang])` branch, replace:
```ts
              const [version, model] = MIKO_VOICES[lang];
              if (lang !== currentLang) {
                dgWs.send(
                  JSON.stringify({
                    type: 'UpdateSpeak',
                    speak: {
                      provider: { type: 'deepgram', version, model },
                    },
                  })
                );
                currentLang = lang;
              }
              contentObj = {
                ok: true,
                voice_language: lang,
                instruction: 'Reply in this language.',
              };
```
with:
```ts
              const [version, model] = MIKO_VOICES[lang];
              if (lang !== currentLang) {
                // Only change the voice when it is really a different voice (en/ur/hi/ja share one voice).
                if (MIKO_VOICES[currentLang]?.[1] !== model) {
                  dgWs.send(
                    JSON.stringify({
                      type: 'UpdateSpeak',
                      speak: {
                        provider: mikoSpeakProvider(version, model),
                      },
                    })
                  );
                }
                currentLang = lang;
              }
              contentObj = {
                ok: true,
                voice_language: lang,
                instruction: MIKO_LANG_INSTRUCTIONS[lang] || 'Reply in this language.',
              };
```

The two English fallback branches already use `MIKO_ENGLISH_VOICE`, which now includes the speed. Leave them as they are.

### 1.8 Update two outdated texts (Urdu/Hindi are no longer "not available")
Replace:
```ts
// Languages Deepgram Flux speech-to-text understands (ur/pa sound like hi to Flux, which is fine:
// Miko answers those in easy English anyway).
```
with:
```ts
// Languages Deepgram Flux speech-to-text understands (ur/pa sound like hi to Flux, which is fine:
// Urdu and Hindi are the same spoken language, and the reply script follows the user's region).
```

In the `set_language` handler (the `MIKO_NO_VOICE_ENGLISH` branch, now only Sindhi / Pashto / Saraiki), replace:
```ts
                'Urdu, Hindi and Punjabi voices are not available on calls. Reply in simple, easy English, never in Urdu or Hindi script.' +
                (!firstUnsupportedNoticeSent
                  ? ' Add one short sweet line that on calls you can only talk in English and other languages, not Urdu or Hindi yet.'
```
with:
```ts
                "That language's voice is not available on calls yet. Reply in simple, easy English, never in that language's script." +
                (!firstUnsupportedNoticeSent
                  ? ' Add one short sweet line that on calls you cannot speak that language yet, so you will talk in English.'
```

## 2. `src/lib/mikoCallAudio.ts`

### 2.1 Jitter-buffer state
Replace:
```ts
  let nextStartTime = 0;
```
with:
```ts
  let nextStartTime = 0;
  let jitterLeadS = 0.4;
  let pendingAudio: Float32Array[] = [];
  let pendingSamples = 0;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let carryByte: number | null = null;
  let turnHadAudio = false;
```

### 2.2 Clear the buffer on barge-in + new playback helpers
Inside `stopAllPlayback`, replace its last lines:
```ts
    activeSources.clear();
    nextStartTime = 0;
  };
```
with this. It ends `stopAllPlayback` and then adds the helper functions right after it:
```ts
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

  // Languages spoken with the Japanese voice use the "English" pitch slider.
  const AYUMI_VOICE_LANGS = new Set(['en', 'ur', 'hi', 'pa', 'ja']);
  const currentPitch = () => (AYUMI_VOICE_LANGS.has(currentLang) ? pitchEn : pitchOther);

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

### 2.3 Use the jitter buffer for incoming audio
In `ws.onmessage`, replace the whole binary-audio block:
```ts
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
```
with:
```ts
      if (evt.data instanceof ArrayBuffer) {
        enqueueAgentAudio(evt.data);
        return;
      }
```

### 2.4 Reset per reply / flush at the end of a reply
Replace:
```ts
      if (type === 'AgentStartedSpeaking') {
        callbacks.onStateChange?.('speaking');
        return;
      }

      if (type === 'AgentAudioDone') {
        callbacks.onStateChange?.('listening');
        return;
      }
```
with:
```ts
      if (type === 'AgentStartedSpeaking') {
        turnHadAudio = false;
        callbacks.onStateChange?.('speaking');
        return;
      }

      if (type === 'AgentAudioDone') {
        // All audio of this reply has arrived: play whatever is still waiting in the cushion.
        flushPendingAudio();
        turnHadAudio = false;
        callbacks.onStateChange?.('listening');
        return;
      }
```

### 2.5 Send the timezone to the server
Replace:
```ts
    const wsUrl = `${wsProtocol}${window.location.host}/ws/miko-call?token=${encodeURIComponent(token)}&lang=${uiLang}`;
```
with:
```ts
    let userTz = '';
    try {
      userTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      userTz = '';
    }
    const wsUrl = `${wsProtocol}${window.location.host}/ws/miko-call?token=${encodeURIComponent(token)}&lang=${uiLang}&tz=${encodeURIComponent(userTz)}`;
```

## 3. Verify before finishing
1. `npm run build` and `npm run lint` (`tsc --noEmit`) pass.
2. **Call Miko:** the greeting is in English with the Japanese voice, a little slower than before, **with no stuttering**. Make a long call (3–4 long answers). If there is a pause once, the next answers must be smooth.
3. **Speak Urdu:** she answers in Urdu (captions in Urdu script) with the same Japanese voice and the same pitch. Replies stay short, one to three sentences.
4. **Speak English again:** English, same voice.
5. **Speak German:** German voice, no error. German has no speed setting, and that is expected.
6. **Interrupt her:** audio stops at once, and the next answer plays normally.
7. Noise gate still works (TV in the background). Mute still works.
8. No other features changed. No voice notes.

## Test results (sandbox, real Deepgram, this exact config)
- **One call flow:** English greeting → user speaks Urdu → `set_language(ur)` → Urdu-script reply spoken with the Japanese voice (11 s) → film question → Urdu reply (12 s) → English question → `set_language(en)` → English (no voice switch needed) → German question → German voice, no error.
- **Before the "keep it short" instruction:** a Hindi reply ran for 51 seconds. With the instruction, Urdu replies are 11–12 seconds.
- **Speed on Aura:** sending `speed` to Aura (German) failed with "Requested model does not support the 'speed' parameter". That is why `mikoSpeakProvider` only adds `speed` for v2 voices.
- **Audio delivery:** Deepgram sends about 1 second of audio up front, then streams at real-time speed. Playing at pitch 1.06 drains the queue about 6% faster than it fills. The 0.4 s cushion plus the auto-grow covers this.
