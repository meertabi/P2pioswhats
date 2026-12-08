# FIX: Miko voice call replies too early (cuts in when the user pauses mid-sentence)

Only change the Miko voice-call code (`server/mikoVoice.ts` and the Miko call screen's WebSocket URL).
Do NOT change anything else. Do NOT add voice notes. All UI text stays English.

## Problem
When the user pauses for less than a second in the middle of a sentence, Miko starts answering the first half.
Example: "Hello, how… (short pause) …are you?" Miko says "Hi!", stops, and then answers again.

**Cause:** the old Deepgram agent used `nova-3` speech-to-text, which has no real end-of-turn detection.
It split one sentence into 2–3 separate turns ("Hello Miko?" / "आपका" / "हाल कैसा है?").

## Already done on the Deepgram side (do not recreate)
A new agent configuration was created and tested: **version 8**, ID **`1162c2ae-f013-410b-98aa-003199d83159`**.

It is the same as version 6 (same prompt, voice, brain, greeting and `set_language` function), with two changes:
- **Speech-to-text:** Deepgram **Flux** (`flux-general-multi`, version `v2`) with built-in end-of-turn detection.
  - `eot_threshold` is `0.9`, so Miko waits until the user has really finished.
  - `eot_timeout_ms` is `5000`.
  - Keyterm: "Miko".
- **`set_language` has `defer_until_eot: true`,** so the voice never switches before the user finishes the sentence.

**Test results (same audio, pauses of 0.3–2.0 s in the middle of a sentence):**

| Agent | Turns per sentence | Language detection | Reply after user stops |
|---|---|---|---|
| Old v6 | 2–3 | once misdetected English as Indonesian | 1.0–1.4 s |
| New v8 | 1, full sentence | correct | 0.5–1.1 s |

Tested in English, German and Urdu/Hindi.

**Flux limitation:** Flux understands only these languages: English, Spanish, French, German, Hindi/Urdu, Russian, Portuguese, Japanese, Italian and Dutch.
For any other language (Turkish, Korean, Chinese, Polish, Arabic…), the server must switch speech-to-text back to `nova-3` multi during the call (step 2 below). This was tested: Deepgram replies `ListenUpdated` and Turkish is transcribed correctly.

## 1. `server/mikoVoice.ts`: use the new agent
Replace every occurrence of `3544a671-dddd-490e-99f7-1661235de107` with `1162c2ae-f013-410b-98aa-003199d83159`.
- This includes the default value used when `DEEPGRAM_MIKO_AGENT_ID` is not set.
- The Settings message stays exactly the same apart from the ID:
  ```json
  {"type":"Settings",
   "audio":{"input":{"encoding":"linear16","sample_rate":16000},
            "output":{"encoding":"linear16","sample_rate":24000,"container":"none"}},
   "agent":"1162c2ae-f013-410b-98aa-003199d83159"}
  ```

## 2. `server/mikoVoice.ts`: switch to nova-3 for languages Flux can't hear
Add near `MIKO_VOICES`:
```ts
// Languages Deepgram Flux speech-to-text understands (ur/pa sound like hi to Flux, which is fine:
// Miko answers those in easy English anyway).
const MIKO_FLUX_STT_LANGS = new Set(['en','es','fr','de','hi','ur','pa','ru','pt','ja','it','nl']);
const MIKO_NOVA_LISTEN = JSON.stringify({
  type: 'UpdateListen',
  listen: { provider: { type: 'deepgram', version: 'v1', model: 'nova-3', language: 'multi', keyterms: ['Miko'] } },
});
```

Then do the following per call:
1. Keep `let listenMode: 'flux' | 'nova' = 'flux';`.
2. Add a helper:
   ```ts
   const useNovaListen = () => {
     if (listenMode === 'nova') return;
     listenMode = 'nova';
     if (dg.readyState === WebSocket.OPEN) dg.send(MIKO_NOVA_LISTEN);
   };
   ```
   Here `dg` is the Deepgram socket of this call.
3. Read the query parameter `lang` on the `/ws/miko-call` upgrade:
   - `const uiLang = String(url.searchParams.get('lang') || '').toLowerCase().match(/^[a-z]{2,3}/)?.[0] || '';`
4. When Deepgram sends `SettingsApplied`, send the `UpdatePrompt` (unchanged). Right after it:
   - if `uiLang && !MIKO_FLUX_STT_LANGS.has(uiLang)`, call `useNovaListen()`.
5. In the `set_language` FunctionCallRequest handler, right after parsing `lang` (before the existing steps):
   - if `!MIKO_FLUX_STT_LANGS.has(lang)`, call `useNovaListen()`.
   - Everything else in that handler stays exactly as it is: the ur/hi/pa → easy English rule, the voice map, and the rule that every request must always get a FunctionCallResponse.
6. Deepgram may now send these new message types: `EndOfTurn`, `ListenUpdated`, `FunctionCallCancelled`.
   - Do not forward them to the client.
   - Do not treat them as errors.
   - For `FunctionCallCancelled`, do nothing.
   - Unknown message types must never end the call. Only `Error` ends the call.

## 3. Miko call screen (client): send the UI language
Change the WebSocket URL to:
```ts
(location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host +
  '/ws/miko-call?token=' + encodeURIComponent(sessionToken) +
  '&lang=' + encodeURIComponent((navigator.language || 'en').slice(0, 8))
```
Keep barge-in exactly as it is: on `UserStartedSpeaking`, stop all scheduled audio. That part is correct.

## 4. Test
1. Call Miko and say "Hello Miko, how… (pause about 1 second) …are you?"
   - Miko must wait and answer once, after the whole sentence.
2. Speak German. Miko switches to the German voice after you finish the sentence.
3. Speak Urdu. Miko answers in easy English (unchanged).
4. Optional: with the browser language set to Turkish, Miko understands Turkish and replies with the Turkish voice.
