# NEW FEATURE: "Call Miko" (live AI voice call with Miko, using Deepgram Voice Agent)

This is a NEW feature. Do NOT change any existing upload, download, chat, P2P voice-call (WebRTC/Metered), EPUB or App Releases code.
Do NOT add voice notes anywhere. All UI text must be in English.

## 0. Already done on the Deepgram side (do not recreate)

One reusable Deepgram agent configuration exists and was tested end-to-end in project `9b724ad3-7d67-421d-8637-fe389b328c34`:

**Agent ID: `3544a671-dddd-490e-99f7-1661235de107`** (name `miko-voice-multi`, version 6)

It already contains:
- **Miko's persona prompt:** cute anime girl, voice rules, and language rules.
- **STT:** `nova-3` with `language: multi` (auto-detects the language the user speaks) and keyterm "Miko".
- **Brain:** groq `openai/gpt-oss-20b`.
- **Default voice:** English, `aura-2-delia-en`, the highest-pitched, youngest-sounding female voice.
- **English greeting.**
- **A client-side function `set_language(language)`:** the AI calls it right before it starts replying in a new language.
- **NO Urdu, Hindi or Punjabi voice (owner's decision).** Miko understands these languages but answers them in simple, easy English. The server enforces this (see 1.4).

Because of this, the server only sends `"agent": "3544a671-dddd-490e-99f7-1661235de107"` in the Settings message.

**Secret:** read the key from `process.env.DEEPGRAM_API_KEY`. The owner adds it in AI Studio Secrets.
- NEVER send this key to the browser.
- NEVER log it.
- NEVER put it in any API response.

**Optional env override:** `DEEPGRAM_MIKO_AGENT_ID`. Default to the ID above.

## 1. Server: new file `server/mikoVoice.ts`

Export `attachMikoVoiceServer(server: HttpServer)`. Call it in the same place `attachWebSocketServer(server)` is called.

### 1.1 WebSocket path and auth
- Use `new WebSocketServer({ noServer: true })` with its own `server.on('upgrade')` handler.
- Handle ONLY pathname `/ws/miko-call`. For any other path, just `return` (do not destroy the socket), so the existing `/ws` handler in `server/ws.ts` keeps working.
- Auth works exactly like `server/ws.ts`:
  - Read `token` from the query and call `verifySessionToken(token)`.
  - If the token is invalid, close with 4001.

### 1.2 Checks before connecting to Deepgram

Each failing check sends `{type:'ended', reason}` first, then closes with 4003:

| Check | Reason sent |
|---|---|
| `DEEPGRAM_API_KEY` missing | `unavailable` |
| platform setting `miko_voice_enabled` is false | `disabled` |
| user already used today's minutes | `limit` |
| user already has an open Miko call (only one per user) | `busy` |
| global open calls ≥ 40 (Deepgram allows 45 concurrent) | `busy` |

### 1.3 Connect to Deepgram
- Open `new WebSocket('wss://agent.deepgram.com/v1/agent/converse', { headers: { Authorization: 'Token ' + process.env.DEEPGRAM_API_KEY } })`.
- On open, send this Settings message BEFORE any audio:
  ```json
  {"type":"Settings",
   "audio":{"input":{"encoding":"linear16","sample_rate":16000},
            "output":{"encoding":"linear16","sample_rate":24000,"container":"none"}},
   "agent":"3544a671-dddd-490e-99f7-1661235de107"}
  ```
- When Deepgram replies `{"type":"SettingsApplied"}`, send ONE `UpdatePrompt` with the per-user context:
  ```json
  {"type":"UpdatePrompt","prompt":"USER CONTEXT: The user's name is <displayName>. Time of day for the user: <morning|afternoon|evening|late night>. <memory block>. Call them by name sometimes."}
  ```
  - Get the memory block from `recallUserMemory({ userId })` in `server/gbrain.ts` (`memory.promptBlock`). Cut it to a maximum of 1500 characters. Fail-open: if it is empty or errors, skip it.
  - Compute time of day the same way `server/companion.ts` does.
- Then send the client `{type:'ready', remainingSeconds, pitchEn, pitchOther}`. These come from the admin settings below.

### 1.4 Automatic language switching (IMPORTANT, already tested and working)

Keep `currentLang = 'en'` per call. Use this voice map (all voices were tested on Deepgram and return 200):

```ts
const MIKO_VOICES: Record<string, ["v1" | "v2", string]> = {
  bg: ['v2', 'flux-gergana-bg'], bn: ['v2', 'flux-sumaiya-bn'], ca: ['v2', 'flux-judit-ca'],
  da: ['v2', 'flux-pernille-da'], de: ['v1', 'aura-2-lara-de'], en: ['v1', 'aura-2-delia-en'],
  es: ['v1', 'aura-2-celeste-es'], et: ['v2', 'flux-triin-et'], fi: ['v2', 'flux-kirsi-fi'],
  fr: ['v1', 'aura-2-agathe-fr'], gu: ['v2', 'flux-hetal-gu'],
  hr: ['v2', 'flux-mihaela-hr'], hu: ['v2', 'flux-kinga-hu'], id: ['v2', 'flux-dewi-id'],
  it: ['v1', 'aura-2-maia-it'], ja: ['v2', 'flux-ayumi-ja'], ko: ['v2', 'flux-soojin-ko'],
  lt: ['v2', 'flux-goda-lt'], lv: ['v2', 'flux-agnese-lv'], mr: ['v2', 'flux-sneha-mr'],
  ms: ['v2', 'flux-izzah-ms'], nl: ['v1', 'aura-2-beatrix-nl'], no: ['v2', 'flux-ida-no'],
  pl: ['v2', 'flux-zuzanna-pl'], pt: ['v2', 'flux-benedita-pt'], ro: ['v2', 'flux-ioana-ro'],
  ru: ['v2', 'flux-polina-ru'], sk: ['v2', 'flux-dominika-sk'], sl: ['v2', 'flux-katja-sl'],
  sv: ['v2', 'flux-charlotta-sv'], ta: ['v2', 'flux-kavya-ta'], te: ['v2', 'flux-sravani-te'],
  tl: ['v2', 'flux-liezel-tl'], tr: ['v2', 'flux-zeynep-tr'], uk: ['v2', 'flux-solomiya-uk'],
  vi: ['v2', 'flux-hoa-vi'], zh: ['v2', 'flux-chiaying-zh'],
};
// Urdu, Hindi and Punjabi are intentionally NOT in the map (no Urdu/Hindi voice on calls).
const MIKO_NO_VOICE_ENGLISH = new Set(['ur', 'hi', 'pa', 'sd', 'ps', 'skr']);
```

When Deepgram sends `{"type":"FunctionCallRequest","functions":[{id, name:"set_language", arguments:"{\"language\":\"xx\"}", client_side:true}]}`, do the following for each function:

1. Parse `language`, lowercase it and take the first 2 letters (keep `skr`).
2. **Urdu/Hindi/Punjabi (`MIKO_NO_VOICE_ENGLISH`):**
   - If `currentLang !== 'en'`, send `UpdateSpeak` with `aura-2-delia-en` (version `v1`) and set `currentLang = 'en'`.
   - Respond with content `{"ok":false,"voice_language":"en","instruction":"Urdu, Hindi and Punjabi voices are not available on calls. Reply in simple, easy English, never in Urdu or Hindi script." + (firstTime ? " Add one short sweet line that on calls you can only talk in English and other languages, not Urdu or Hindi yet." : " Do not repeat the apology.")}`.
   - `firstTime` is true only the first time in this call (keep a per-call flag).
3. **If `MIKO_VOICES[lang]` exists:**
   - If `lang !== currentLang`, send `{"type":"UpdateSpeak","speak":{"provider":{"type":"deepgram","version":V,"model":M}}}`, then set `currentLang = lang`.
   - Then ALWAYS send:
     ```json
     {"type":"FunctionCallResponse","id":"<id>","name":"set_language","content":"<JSON string>"}
     ```
     The content is `{"ok":true,"voice_language":lang,"instruction":"Reply in this language."}`.
4. **Any other language without a voice** (e.g. `ar`, `fa`): treat it exactly like step 2 (English voice, easy English), with the instruction text saying "That language's voice is not available on calls" instead of naming Urdu/Hindi.
5. Send the client `{type:'lang', lang: currentLang}` so the UI can show it.
6. You MUST always answer every FunctionCallRequest. Otherwise the agent stays silent.

### 1.5 Relay
- Client binary frames (PCM16 mono 16 kHz) go straight to Deepgram.
- Deepgram binary frames (PCM16 mono 24 kHz) go straight to the client.
- Deepgram JSON goes to the client ONLY for these types:
  - `ConversationText` ({role, content})
  - `UserStartedSpeaking`
  - `AgentThinking`
  - `AgentStartedSpeaking`
  - `AgentAudioDone`
- Deepgram `Error` becomes client `{type:'ended', reason:'error'}`, then close both sides. Log the error description WITHOUT the key.
- Ignore `History`, `LatencyReport`, `Welcome`, `Warning`, `PromptUpdated`, `SpeakUpdated` and `FunctionCallResponse` echoes. Do not forward them.
- Every 8 s, send `{"type":"KeepAlive"}` to Deepgram.

### 1.6 Limits and auto hang-up
- Count call seconds from `ready`.
- Silence hang-up: if there has been no `UserStartedSpeaking` and no user `ConversationText` for `miko_voice_silence_seconds` (default 30), AND Miko is not speaking, end the call with reason `silence`.
- Hard stop: end with reason `limit` when either of these is reached:
  - this call's length hits `miko_voice_max_call_minutes` (default 10);
  - the user's remaining daily seconds hit 0.
- When ending for any reason:
  - Close both sockets.
  - Remove the call from the active maps.
  - Add the used seconds to today's usage, rounded up.
- When the client sends text `{"type":"hangup"}`, end normally with reason `hangup`.

### 1.7 Usage table
- New table `miko_voice_usage(user_id TEXT, day TEXT, seconds INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id, day))`.
  - `day` = date in Asia/Karachi, `YYYY-MM-DD`.
  - Create it where the other tables are created, using the repo's `db.prepare(...)` style.
  - Upsert with `ON CONFLICT(user_id, day) DO UPDATE SET seconds = miko_voice_usage.seconds + excluded.seconds`.

### 1.8 Memory and call log (after the call ends)
- Fire-and-forget: if the call had at least one user and one assistant `ConversationText`, call `rememberFromTurn({ userId, userText: <user lines joined, max 1500 chars>, assistantText: <Miko lines joined, max 1500 chars>, conversationId: 'miko-voice-call' })`.
- Insert ONE normal message from Miko into the user's Miko chat, in English: `📞 Voice call with Miko · 3 min 12 s`.
  - Do it the same way Miko's normal replies are stored, so it syncs.
  - Do NOT store audio. Do NOT store the full transcript.

## 2. REST and admin settings

**`GET /api/miko-call/status`** (logged-in user). Returns:
`{ enabled, configured: !!DEEPGRAM_API_KEY, dailyMinutes, usedSeconds, remainingSeconds, maxCallMinutes, pitchEn, pitchOther }`

**New platform settings.** Add them to the config parser in `server/config.ts` and to the admin `PUT /khuljasimsim/settings` key list, the same way `p2pBuddyEnabled` / `p2p_buddy_enabled` is done:

| Config key | DB key | Type | Default |
|---|---|---|---|
| `mikoVoiceEnabled` | `miko_voice_enabled` | bool | true |
| `mikoVoiceDailyMinutes` | `miko_voice_daily_minutes` | int 0–600 | 10 (0 means unlimited) |
| `mikoVoiceMaxCallMinutes` | `miko_voice_max_call_minutes` | int 1–60 | 10 |
| `mikoVoiceSilenceSeconds` | `miko_voice_silence_seconds` | int 10–120 | 30 |
| `mikoVoicePitchEn` | `miko_voice_pitch_en` | number 1.00–1.25 | 1.12 (English voice pitch; this is what makes it sound like a cute anime girl) |
| `mikoVoicePitchOther` | `miko_voice_pitch_other` | number 1.00–1.25 | 1.06 (pitch for all other languages; those voices are already high, so more pitch sounds unnatural) |

Also expose `mikoVoiceEnabled` in `/api/platform/public` so the client can hide the button.

**Admin panel** (settings tab, next to the P2P Buddy switch):
- "Miko voice calls" ON/OFF switch.
- Number inputs for the minutes, call length and silence settings.
- Two "Voice cuteness (pitch)" sliders from 1.00 to 1.25: "English" and "Other languages".
- Show "Deepgram key: configured / missing". Never show the key itself.
- Show "Calls active now: N" and "Minutes used today (all users): N".

## 3. Client UI

- **Call button.** In the chat header of the Miko companion chat (user id `companion-miko-001`), show a 📞 call button.
  - Show it ONLY when `mikoVoiceEnabled` is true.
  - The normal P2P WebRTC call button must NOT be used for Miko.
- **No language picker.** The call always starts in English, and Miko switches automatically to whatever language the user speaks.
- **Tapping 📞:** a small confirm sheet:
  - Title: "Call Miko".
  - Text: "<remaining> min left today · Speak in any language".
  - Button: "Call".
- **Call screen:** a full-screen WhatsApp-style dark screen (`#0B141A`, green `#00A884`).
  - Miko's avatar and the name "Miko".
  - Status text: "Connecting…" → "Listening…" / "Miko is speaking…" / "Thinking…".
  - A small language chip showing the current language from `{type:'lang'}`, e.g. "EN", "UR", "DE".
  - Call timer mm:ss and "x min left today".
  - Buttons: Mute (sends silence frames instead of the mic) and a red End button. The End button sends `{"type":"hangup"}` and closes.
  - Optional live captions with the last 2 `ConversationText` lines. Set `dir="auto"` on each line.
  - The screen stays awake while the call is active (Wake Lock API if available).
- **When the call ends** (English toasts):

  | Reason | Toast |
  |---|---|
  | `limit` | "Daily Miko call limit reached. Try again tomorrow." |
  | `silence` | "Call ended due to silence." |
  | `busy` | "Miko is busy right now, please try again in a minute." |
  | `disabled` | "Miko calls are turned off." |
  | `unavailable` / `error` | "Couldn't connect to Miko. Please try again." |

## 4. Client audio code (new file `src/lib/mikoCallAudio.ts`)

**Mic:**
- `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })`.
- Use an `AudioContext` plus an **AudioWorklet** that downsamples to 16000 Hz mono and converts Float32 to Int16 little-endian.
- Send binary frames of 20 ms = 320 samples = 640 bytes.
- When muted, send 640-byte frames of zeros instead of stopping.

**Playback, with the cute anime pitch:**
- Use a separate `AudioContext({ sampleRate: 24000 })`.
- Convert incoming Int16 to Float32 into an `AudioBuffer`.
- For each buffer, create an `AudioBufferSourceNode` with `playbackRate.value = pitch`. Use `pitch = pitchEn` (default 1.12) while the current language from `{type:'lang'}` is `en`; otherwise use `pitchOther` (default 1.06). This makes the voice sound younger and cuter, like an anime girl.
- Schedule buffers back-to-back with a running `nextStartTime`. Each buffer lasts `buffer.duration / pitch` seconds, so there are no gaps or overlaps.
- **Barge-in:** on `UserStartedSpeaking`, immediately stop all scheduled sources and reset `nextStartTime`, so Miko stops talking when the user interrupts.

**WebSocket:**
- Connect to `(location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/miko-call?token=' + sessionToken`.
- Use a relative host only. Never use localhost.
- Set `binaryType = 'arraybuffer'`.

**Cleanup:** on end, stop mic tracks, close both AudioContexts, close the socket and release the wake lock.

**Platforms:** this must work in Chrome, in the Android app's WebView and in the Windows app (WebView2). Mic permission is already granted there for normal voice calls.

## 5. Verify before finishing

1. `npm run build` and the TypeScript check pass.
2. With `DEEPGRAM_API_KEY` set, open the Miko chat and tap 📞.
   - Miko greets in English: "Hiii! It's me, Miko!…" in a cute, high voice.
   - Speak Urdu or Hindi: she understands, answers in easy English with the English voice, and says only once that she can't speak Urdu/Hindi on calls yet.
   - Speak German: she switches to the German voice and answers in German.
   - Speak English again: she switches back.
   - When you interrupt, her audio stops.
3. With the admin switch OFF, the 📞 button disappears and the WS closes with `disabled`.
4. Set daily minutes to 1. The call ends after 1 minute with the limit toast, and `/api/miko-call/status` shows `remainingSeconds: 0`.
5. Search the built client bundle for the key: `grep -r "DEEPGRAM" dist/` must not contain the key value.
6. No other features changed. No voice notes added.
