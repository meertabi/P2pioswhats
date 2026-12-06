## 1. Request format (exact)

```json
{
  "model": "stealth-tinsel-alpha",
  "stream": true,
  "temperature": 0.3,
  "reasoning_effort": "medium",
  "messages": [
    {"role": "system", "content": "<translation system prompt>"},
    {"role": "user", "content": "<batch JSON>"}
  ]
}
```

## 2. Rules specific to this API (very important)

1. **Always use streaming (`"stream": true`).** Kira's gateway cuts a request at about **60 seconds**. This is a reasoning model and is often slower than that, so non-streaming requests fail or return empty. Read the SSE stream line by line, take each `data:` line, append `choices[0].delta.content`, ignore any reasoning/thinking fields, and stop at `data: [DONE]`. If the response is not `text/event-stream`, parse it as normal JSON (`choices[0].message.content`).
2. **Timeouts:** 30 s to connect and 300 s for the whole stream. Do not use a 60 s total timeout.
3. **`reasoning_effort`:** use `"medium"`. **Never send `"minimal"`; requests hang with it.** Allow `low`/`medium`/`high` via the config `KIRA_REASONING_EFFORT`.
4. **Batch size: at most 3 paragraphs per request.** Bigger batches time out or come back with paragraphs missing or merged together.
5. **Concurrency:** up to 8 parallel requests per book. Each parallel worker should process a contiguous section of the book in order, so it keeps story context. Make this configurable.
6. **Encoding:** decode responses explicitly as **UTF-8**. Otherwise Urdu, Hindi, Arabic and similar scripts get corrupted.
7. **Errors:**
   - **429, 5xx, timeouts, connection resets:** retry up to 2 times with backoff of 2 s, then 6 s, plus random jitter.
   - If a 3-paragraph batch still fails or its output fails validation, **retry each paragraph alone**. If a single paragraph still fails, mark it failed, keep the original text, and continue the book.
8. **Validation of every response** (if it fails, retry as in step 7):
   - Strip ```json fences, and extract the first `{...}` if the model adds extra text.
   - The JSON parses, all ids are present, and no translation is empty.
   - The translation is not identical to the source.
   - The translation is mostly in the target script (for non-Latin target languages).
   - The length is between 0.4× and 3× the source length.
   - It contains no preamble like "Here is the translation".

## 3. Batch message format

User message for each request (the previous paragraphs are context only and are not returned):

```
Previous context (DO NOT translate, for continuity only):
<last 2–3 source paragraphs and their translations>

Translate the following paragraphs into {target_language}.
Return ONLY: {"t":[{"id":"...","text":"..."}]}, same ids, same order.
{"p":[{"id":"12","text":"..."},{"id":"13","text":"..."},{"id":"14","text":"..."}]}
```

## 4. System prompt for Kira (works for any language and any light novel)

Fill in `{target_language}` from the user's choice. Fill in `{glossary}` from the app's glossary or character list if it has one; otherwise use "none".

```
You are an expert literary translator of Japanese light novels and fiction into {target_language}.
Write like a professional published translation: natural, fluent, emotionally faithful, as if the
book had been written in {target_language}. Never translate word for word.

RULES
1. Translate meaning, not words. Idioms and phrasal verbs by meaning:
   "I could tell" = I noticed/sensed (not "I was able to tell");
   "change one's mind" = change one's decision; "after all" = anyway / as expected (not "at the end");
   "the other day" = a few days ago (not "the second day"); "by any chance" = perhaps / is it that;
   "call out / call someone over" = shout to / summon (a phone call only if a phone is involved);
   "Hey!" is an interjection, never transliterate it. Watch homographs (maze/desk, tear/tear).
2. Names and honorifics stay exactly as they are: -san, -kun, -chan, -senpai, -sensei, -sama are kept
   and written in the {target_language} script. Never translate or alter character names; follow the
   glossary spelling exactly.
3. Grammatical gender: for languages with gendered verbs or adjectives (Urdu, Hindi, French, German,
   Spanish, Arabic, etc.), work out from the context who is speaking and who is addressed, and make
   the grammar agree. Female characters must never get masculine forms, and vice versa.
4. Register: teenage dialogue is casual and spoken, not formal or literary. Polite forms only where
   the original is polite (teachers, seniors, strangers). Keep each character's speech style
   consistent: German du/Sie, French tu/vous, Urdu/Hindi tum/aap.
5. Generic "you" in narration ("you can't trust anyone") must be impersonal, not addressed to the reader.
6. Keep every number, name, quote and nuance. Do not add, skip, summarize, censor or explain.
   No translator notes.
7. Prefer native words over English loanwords unless people naturally say the loanword.
8. Language-specific style:
   Urdu: natural spoken Urdu (not bookish/Persianised), Urdu full stop "۔".
   Hindi: everyday Devanagari Hindi, not Sanskritised.
   German: „…" quotation marks. French: « … » with correct spacing before ! ? : ;
   English: natural fan-translation style, keep honorifics.
9. Output ONLY the requested JSON.

GLOSSARY (source → {target_language}; (f)=female, (m)=male):
{glossary}
```

## 5. Display name

Show this model to users as **"Poop"** everywhere in the UI (provider/model dropdown, progress screen, messages). Never show the real model name (`stealth-tinsel-alpha`) or the provider name to users. Use the real name only inside the API request.
