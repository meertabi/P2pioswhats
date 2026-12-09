# FIX: Poop💩 (beta) EPUB translation engine — model name

Only change `server/translate.ts`. Do not change anything else. Do not add voice notes.

## Problem
`KIRA_MODEL_ID` is hard-coded to `'stealth-tinsel-alpha'`.
- Kira AI does not offer this model; it is not in Kira's model list.
- The owner's Kira API key is allowed to use only `subq-savant-1.4`.
- Because of this, every translation request fails with HTTP 403 `model_not_allowed`.

## Change
In `server/translate.ts`, replace:
```ts
const KIRA_MODEL_ID = 'stealth-tinsel-alpha';
```
with:
```ts
const KIRA_MODEL_ID = (process.env.KIRA_MODEL || 'subq-savant-1.4').trim();
```

In the `poop:` label (around line 118), replace `(Kira stealth-tinsel-alpha)` with `(Kira)`.
This is only an internal label. Users still only ever see "Poop💩 (beta)", and the masking rules stay unchanged.

Everything else stays exactly the same:
- the request body (`stream: true`, `temperature: 0.3`, `reasoning_effort`, `messages`);
- the timeouts;
- the batch validation;
- the endpoint URL handling.

## Secrets (owner sets these in AI Studio)

| Secret | Value |
|---|---|
| `KIRA_API_URL` | `https://kiraai.vn/api/v1` |
| `KIRA_API_KEY` | the owner's `kira_…` key |
| `KIRA_MODEL` (optional) | `subq-savant-1.4` |

## Tested
The exact request shape used by `callKiraStreamingOnce` was sent with model `subq-savant-1.4` to `https://kiraai.vn/api/v1/chat/completions`. The headers matched too, including `User-Agent: aistudio-build`.
- Result: HTTP 200, a streamed SSE response, a correct Urdu translation, and `data: [DONE]` at the end.
