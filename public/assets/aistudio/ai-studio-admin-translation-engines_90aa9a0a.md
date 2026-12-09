# AI Studio Prompt — Admin-controlled Translation Engines

This prompt covers two things:

- the model and prompt for each existing engine;
- **new custom engines** with their own API URL, keys, model and prompt.

Copy everything below the line into AI Studio.

---

## Goal

Add a new admin panel tab, **"Translation Engines"**. From this tab the admin can do the following for every AI translation engine, without redeploying and without touching AI Studio Secrets:

1. **Change the model** used by that engine's API key, for example switch the Poop engine from one Kira model to another.
2. **Edit the translation prompt** (the style and rules prompt) used by that engine.
3. **Edit the glossary / book-context (Pass-1) prompt** used by that engine. This is an advanced setting.
4. **Test** the new model and prompt on a sample paragraph before saving.
5. **Reset** to the built-in defaults, and **restore** an earlier saved version.
6. **Add brand-new translation engines** (Part 6). For each one the admin sets:
   - the provider, base API URL and one or more API keys;
   - the model and fallback models;
   - a dedicated translation prompt and glossary prompt;
   - limits and options.

   A new engine works exactly like the built-in engines: access codes, the user studio, jobs, resume, and the cloud backup.

Changes must take effect on the server immediately, including for the next batch of jobs that are already running. They must also survive restarts and redeploys.

**Hard rule: zero behaviour change by default.** When the admin has saved nothing for an engine (empty model and empty prompts), every engine must behave exactly as it does today. The prompts sent to the AI must be byte-identical. There are only two intended exceptions:

- **(a)** the Kira default model (Part 2);
- **(b)** the German quotation-mark fix in the Poop default prompt (Part 2, step 4b).

The app UI must be **English only**. User-facing pages and public API responses must **never** reveal the provider or model name. Keep using `TIER_PUBLIC_LABELS`. Everything in this task is admin-only.

The engines are defined in `server/translate.ts`, where `EngineTier = 'pro' | 'lite_pro' | 'lite_max' | 'spitze' | 'bunny' | 'poop'`:

| Tier | Public name | Provider (admin only) | Current model source | Prompt used today |
|---|---|---|---|---|
| `pro` | Pro | Gemini | `TIER_TO_MODEL.pro` | `translateBatchSegments` system instruction + `getHonorificInstructions` |
| `lite_pro` | Lite Pro | Gemini | `TIER_TO_MODEL.lite_pro` | same as above |
| `spitze` | Spitze | Groq (`GROQ_TRANSLATE_API_KEY`) | `SPITZE_MODEL_PRIORITY` + discovery | same as above |
| `bunny` | Bunny | A2Agent DeepSeek (`A2AGENT_API_KEY`) | `BUNNY_MODEL_PRIORITY` + discovery | same as above |
| `poop` | Poop💩 (beta) | Kira (`KIRA_API_KEY` + `KIRA_API_URL`) | `const KIRA_MODEL_ID` (line ~1211) | `buildKiraSystemPrompt` + `buildKiraUserPrompt` |
| `lite_max` | Lite Max | DeepL | none | none (DeepL has no model or prompt) |

---

## Part 0 — Fix: admin-saved API keys are lost after a restart (required)

Today `PUT /api/khuljasimsim/apikeys` in `server/routes.ts` (~line 7196) does two things:

- it sets `process.env[keyName]`;
- it writes `platform_settings` key `app_secret_<KEY>` into **local SQLite only**.

Two problems follow from this:

- (a) Nothing ever loads `app_secret_*` back into `process.env` on boot.
- (b) The row is never pushed to Cloud SQL.

As a result, a key changed from the admin panel silently disappears when Cloud Run restarts or scales.

Fix it as follows:

1. In the PUT handler, right after the upsert, call `persistPlatformSettingKeyToCloudBg(\`app_secret_${keyName}\`)`. Import it from `./cloudSync.ts`.
2. Create `export function applyAdminSecretOverrides(): void` in a small new file, `server/adminSecrets.ts`.
   - It reads `SELECT key, value FROM platform_settings WHERE key LIKE 'app_secret_%'`.
   - For every row whose key (with the prefix removed) is in the same allow-list used by the PUT handler, and whose value is **non-empty**, it sets `process.env[KEY] = value`.
   - Empty values are ignored, which means "use the AI Studio Secret".
   - Move the allow-list into this file as an exported `ADMIN_SECRET_ALLOWED_KEYS` Set, and reuse it in the routes.
3. In `server.ts`, call `applyAdminSecretOverrides()` once at startup. Then call it **again** inside the `ensureCloudSqlHydrated()` promise chain, before `resumeInterruptedTranslateJobsOnBoot()`. This way the Cloud SQL values win after hydration.
4. Add `export async function refreshAdminSecretsFromCloud(): Promise<void>`. If `pgDb` exists, it reads the `app_secret_%` rows from Cloud SQL, upserts them into SQLite, and calls `applyAdminSecretOverrides()`. Give it a 30-second in-memory TTL guard. Call it, without awaiting, at the start of every translate job. This keeps multiple Cloud Run instances in sync.

---

## Part 1 — Engine config store (new file `server/translateEngineConfig.ts`)

```ts
export type ConfigurableEngine = 'pro' | 'lite_pro' | 'spitze' | 'bunny' | 'poop';

export interface EngineConfig {
  model: string;                 // '' = built-in default / automatic
  fallbackModels: string[];      // spitze & bunny only; [] = built-in priority list
  allowAutoDiscovery: boolean;   // spitze & bunny: also try other models found via /models (default true = today's behaviour)
  temperature: number | null;    // null = built-in default (never sent for Gemini)
  reasoningEffort: 'low' | 'medium' | 'high' | null; // poop only; null = env KIRA_REASONING_EFFORT or 'medium'
  concurrency: number | null;    // poop only, 1..8; null = env KIRA_CONCURRENCY or 8
  translationPrompt: string;     // '' = built-in default prompt
  glossaryPrompt: string;        // '' = built-in default Pass-1 prompt
  updatedAt: string | null;
  updatedBy: string | null;      // admin email / id
}
```

**Storage:**

- One `platform_settings` row per engine, with key `translate_engine_cfg_<tier>` and the value as JSON.
- Version history goes in key `translate_engine_cfg_<tier>_history`, a JSON array holding the **last 10** saved configs, newest first.
- On every save, upsert both rows, then call `persistPlatformSettingKeyToCloudBg(key)` for each.

**Exports:**

- `getEngineConfig(tier)`: returns the merged config with defaults applied. It reads SQLite with an in-memory cache, and the cache is invalidated on save.
- `saveEngineConfig(tier, partial, adminId)`: validates, saves, and pushes the old version into history.
- `resetEngineConfig(tier, adminId)`: saves an all-default config. The reset itself is also recorded in history.
- `getEngineHistory(tier)`
- `restoreEngineVersion(tier, index, adminId)`
- `refreshEngineConfigFromCloud()`: reads the `translate_engine_cfg_%` rows from Cloud SQL with a 30 s TTL guard, upserts them into SQLite, and clears the cache. Call it, without awaiting, at the start of every job and before each test run.

**Validation in `saveEngineConfig`:**

- `model`: trimmed, maximum 120 characters, allowed characters `[A-Za-z0-9._:/@-]`.
- `fallbackModels`: maximum 12 entries, each following the same rule.
- `temperature`: `null` or a number from 0 to 1.5.
- `concurrency`: `null` or an integer from 1 to 8.
- `translationPrompt` and `glossaryPrompt`: maximum 12,000 characters each.
- The engine must be a `ConfigurableEngine`. `lite_max` is rejected with "DeepL has no model or prompt settings."

**Prompt placeholders.** Replace these with a simple, safe string `replaceAll` (never `eval` or a template engine):

| Placeholder | Value |
|---|---|
| `{{sourceLanguage}}` | the source language label (for Kira, use the same `srcLabel` logic as today) |
| `{{targetLanguage}}` | the target language |
| `{{honorifics}}` | the output of `getHonorificInstructions(targetLanguage)` (Gemini, Groq and Bunny defaults use it) |
| `{{glossary}}` | the glossary text (Kira: `buildKiraGlossaryBlock` output). If the custom prompt does **not** contain `{{glossary}}`, the locked part appends the glossary automatically (see below). |

**Built-in defaults.** Export `getDefaultTranslationPrompt(tier)` and `getDefaultGlossaryPrompt(tier)`. They return the **current** prompt text written as templates using the placeholders above, so the admin can click "Load default into editor" and edit from there.

- **Gemini, Groq and Bunny translation default:** exactly these two parts of today's `systemInstruction` in `translateBatchSegments`:
  - `You are an award-winning literary translator translating from {{sourceLanguage}} into {{targetLanguage}}.`
  - `{{honorifics}}`

  They are joined with `'\n\n'` as today.
- **Poop translation default:** today's `buildKiraSystemPrompt` text from `You are an expert literary translator…` through the end of **rule 7**, with `{{sourceLanguage}}` and `{{targetLanguage}}` placeholders.
- **Glossary defaults:**
  - Gemini, Groq and Bunny: today's Pass-1 system instruction text in `generateBookContextPass1`.
  - Poop: `You extract a consistent literary glossary and character list for translating into {{targetLanguage}}. Output ONLY valid JSON.`

### Locked format section (not editable, always appended by code)

The parsers depend on the output format, so the admin must **never** be able to break it. The editable prompt is only the style and rules part. Code always appends the locked block after it.

- **Gemini, Groq and Bunny:** append today's `FORMATTING RULES:` block (the four `[[N]]…[[/N]]` lines) unchanged, joined with `'\n\n'` exactly as today.
- **Poop:** append, unchanged:
  - `8. Output ONLY the requested JSON object: {"t":[{"id":"...","text":"..."}]}.`
  - the empty line;
  - the `GLOSSARY (source → {{targetLanguage}}; (f)=female, (m)=male):` header and the glossary text.

  If the custom prompt already contains `{{glossary}}`, skip the glossary part of the locked block so the glossary is not sent twice.
- **Glossary / Pass-1 prompts:** the required JSON shape (`translatedTitle`, `summary`, `characters`, `glossary`, `styleGuidelines`) stays in the code-built user prompt. It is not editable.
- **User prompts stay code-built and are not editable:** the `[[N]]` paragraph payload, `buildKiraUserPrompt`, and the continuity blocks.
- `validateAndParseKiraBatch`, `parseBlockTaggedResponse`, the retries and the batching all stay exactly as they are.

Export `getLockedFormatPreview(tier)`, which returns the locked block as plain text. The admin UI shows it read-only.

**Byte-identical check:** with an empty `translationPrompt`, the final system prompt string must equal today's string exactly. Add a small unit test, `server/translateEngineConfig.test.ts`, that asserts this for all five engines and for Urdu, Hindi, German and Japanese targets.

---

## Part 2 — Wire the config into every engine (`server/translate.ts`)

1. **Gemini (`callGemini`):**
   - Use `const model = getEngineConfig(params.tier).model || TIER_TO_MODEL[params.tier];`.
   - Still never send a temperature to Gemini.
2. **Spitze (`callGroqTranslate`):**
   - Build the ordered list as follows:
     - first, `cfg.model` if set (pinned first);
     - then `cfg.fallbackModels`, or `SPITZE_MODEL_PRIORITY` if that list is empty;
     - then, only if `cfg.allowAutoDiscovery` is true, the other discovered models exactly as today.
   - Remove duplicates and keep the order. Keep the existing blocked-model and 429 logic.
   - Temperature is `cfg.temperature ?? 0.35`.
3. **Bunny (`callA2AgentDeepSeek`):**
   - Use the same logic as Spitze, with `BUNNY_MODEL_PRIORITY`. Temperature is `cfg.temperature ?? 0.35`.
   - Keep the existing "retry without temperature" fallback.
4. **Poop (Kira):**
   - Delete `const KIRA_MODEL_ID = …` and add:
     ```ts
     function getKiraModelId(): string {
       return getEngineConfig('poop').model || (process.env.KIRA_MODEL || '').trim() || 'subq-savant-1.4';
     }
     ```
     Use it in the `callKiraStreamingOnce` payload (`model: getKiraModelId()`).
     - **Note:** `stealth-tinsel-alpha` returns 403 `model_not_allowed` on Kira. The current API key only allows `subq-savant-1.4`, so this **must** be the default.
   - `getKiraReasoningEffort()`: return `cfg.reasoningEffort`, else the env value, else `'medium'`. Never send "minimal".
   - `getKiraConcurrency()`: return `cfg.concurrency`, else the env value, else 8, clamped to 1–8.
   - Temperature is `cfg.temperature ?? 0.3`.

   **4b. German quotation-mark fix.** In `buildKiraSystemPrompt` rule 7, the text today reads `German: „…" quotation marks.` The closing mark is a plain ASCII `"`. Because the answer must be JSON, this tells the model to put unescaped `"` characters inside JSON strings, which breaks the JSON. In tests, DeepSeek failed every German batch because of this. Change the line to `German: „…“ quotation marks (the closing mark is “, never a plain ").` The default template from Part 1 must contain this fixed line, and the unit test must expect it.

5. **Prompt building:** make one helper, `buildEngineSystemPrompt(tier, { sourceLanguage, targetLanguage, glossaryText })`. It returns the editable part (the custom prompt, or the default template, with placeholders filled) plus the locked part. Use it in these places:
   - `translateBatchSegments` (for the Gemini, Groq and Bunny `systemInstruction`; also used for the single-paragraph retry);
   - `buildKiraSystemPrompt` (Poop);
   - the system prompts in `generateBookContextPass1`, using `glossaryPrompt` (Poop and the other LLM tiers);
   - the system prompt in `enrichGlossaryForChapter`, also using `glossaryPrompt` (only the first line is replaced; the honorifics and JSON lines are kept).
6. Settings are read **live**, so a saved change applies to the next batch of a running job. At the start of each job, call `refreshEngineConfigFromCloud()` and `refreshAdminSecretsFromCloud()`, both without awaiting.
7. Add `engineModels` to the `GET /api/khuljasimsim/translate/codes` `engineStatus` response, for example `{ pro: 'gemini-…', poop: 'subq-savant-1.4', … }`, holding the **effective** model per engine. This response is admin-only.

---

## Part 3 — Admin API (add to `createKhuljasimsimTranslateRouter`, which already has `requireAdmin`)

All routes live under `/api/khuljasimsim/translate/engines`.

| Method & path | What it does |
|---|---|
| `GET /engines` | Lists all 6 engines. For each, returns: `tier`, `publicName`, `adminLabel`, `configurable` (`false` for `lite_max`), `keyConfigured` (boolean; for Kira, the key **and** URL), the `config` (saved raw values), the `effective` values (`model`, `temperature`, `reasoningEffort`, `concurrency`, `fallbackModels`), `defaultTranslationPrompt`, `defaultGlossaryPrompt`, `lockedFormatPreview`, and `placeholders`. **Never return API key values here.** |
| `PUT /engines/:tier` | Body: a partial `EngineConfig`. Validates and saves (Part 1). **If the model changed and `force !== true`**, run a quick access check first (see below). If the provider answers 401, 403 or 404, or a "model_not_allowed" / "model not found" error, reject with HTTP 400 and the provider's message, for example `Model not allowed for this key. Provider said: Allowed models: subq-savant-1.4`. The UI then offers "Save anyway". Returns the updated engine object. |
| `POST /engines/:tier/reset` | Resets to defaults and returns the engine object. |
| `GET /engines/:tier/history` | Returns the last 10 versions (`updatedAt`, `updatedBy`, and a short summary of `model` plus the first 80 characters of the prompt). |
| `POST /engines/:tier/restore` | Body `{ index }`. Restores that version. |
| `GET /engines/:tier/models` | Fetches the provider's model list with the configured key and returns `{ models: string[], note?: string }`. Errors return HTTP 502 with a message. |
| `POST /engines/:tier/test` | Runs a one-batch test with an optional unsaved draft config (see below). |

**Quick access check** (used by `PUT /engines/:tier`): a 1-message, non-streaming chat call (`"Reply with OK"`, with `max_tokens` around 5). For Gemini, use `generateContent` with the candidate model. The timeout is 20 s.

**Model list sources** (`GET /engines/:tier/models`):

- Gemini: `ai.models.list()`, filtered to models that support `generateContent`.
- Spitze: `https://api.groq.com/openai/v1/models`, filtered with `SPITZE_NON_CHAT_RE`.
- Bunny: `A2AGENT_MODELS_URL`, filtered with `BUNNY_NON_CHAT_RE`.
- Poop: GET `<KIRA base>/models`, where the base is `resolveKiraEndpointUrl()` with `/chat/completions` replaced by `/models`. For Kira, also return `note: "This list shows all Kira models; your key may only allow some of them. Use Test to confirm."`

**Test endpoint** (`POST /engines/:tier/test`):

- Body: `{ draft?: Partial<EngineConfig>, sourceLanguage?: string (default 'English'), targetLanguage: SupportedLanguage, text: string, glossary?: string }`.
- `text` holds at most 3 paragraphs separated by blank lines, maximum 2,000 characters in total.
- `glossary` is an optional list of lines in the form `Name (f) → Translated`, used to build a small `BookContext`.
- Behaviour:
  - It runs the **real code path** with the draft merged over the saved config (nothing is saved):
    - Poop: `buildKiraSystemPrompt` → `buildKiraUserPrompt` → `callKiraStreamingOnce` → `validateAndParseKiraBatch`;
    - other tiers: the same path as `translateBatchSegments` → `parseBlockTaggedResponse`.
  - Timeout 120 s. At most 1 test running at a time per admin, plus a simple in-memory limit of 20 tests per 10 minutes.
- Returns `{ ok, model, latencyMs, outputs: string[], validationErrors: string[], systemPromptPreview: string (the full final system prompt, truncated to 15,000 characters), raw: string (truncated to 4,000 characters) }`.
- Provider errors are returned as `{ ok:false, error }` with the provider message. Never include the API key.

---

## Part 4 — Admin UI: new tab "Translation Engines"

- Create the new component `src/components/AdminTranslationEnginesTab.tsx`.
- In `src/pages/AdminDashboardPage.tsx`, add `{ id: 'engines', label: 'Translation Engines', icon: Cpu }` right after `'translate'` (AI Translate Codes), and render `{tab === 'engines' && <AdminTranslationEnginesTab />}`.
- Use `adminApiRequest` and the toasts, with the same visual style as `AdminApiKeysTab`: `bg-white dark:bg-[#111B21]`, `#00A884` accents, rounded-2xl cards. It must be mobile-friendly.

### Engine cards

Show one collapsible card per engine, in the order Pro, Lite Pro, Spitze, Bunny, Poop💩 (beta), Lite Max.

**Card header:**

- the public name plus the admin label (provider);
- the effective model as a monospace chip;
- a key status badge: "Key ready" in green, or "Key missing" in red with a "Go to API Keys" link that switches to the `apikeys` tab;
- a "Custom prompt" badge when the prompt is not the default.

**Lite Max (DeepL):** the card shows only the key status and the text "DeepL does not use an AI model or prompt — nothing to configure."

**Body, section "Model":**

- A text input with a `<datalist>`, filled by a **"Load models"** button that calls `/models`. Show the Kira note when it is present.
- Placeholder text: `Default: <effective default model>`. An empty value means "use default".
- Spitze and Bunny only:
  - a "Fallback models (one per line, tried in order)" textarea;
  - an "Also try other available models automatically" toggle.
- A temperature number input (0–1.5, step 0.05). It is empty by default and shows the default value as its placeholder. It is hidden for Pro and Lite Pro.
- Poop only:
  - a "Reasoning effort" select (Default / Low / Medium / High);
  - a "Parallel requests" number input (1–8, empty = default), with the hint "Lower this (e.g. 3–4) if many paragraphs fail."

**Body, section "Translation prompt":**

- A large monospace textarea (min height 320px, with a character counter out of 12,000).
- Buttons: **"Load default into editor"** and **"Clear (use default)"**.
- A help line listing the placeholders: `{{sourceLanguage}} {{targetLanguage}} {{honorifics}} {{glossary}}`.
- A read-only grey box below it, titled **"Locked output format (added automatically — cannot be edited)"**, showing `lockedFormatPreview`.

**Body, section "Glossary / book-context prompt"** (collapsed by default, labelled "Advanced"): the same editor controls, using `glossaryPrompt`.

**Body, section "Test before saving":**

- Inputs:
  - a source language select (default English);
  - a target language select using the app's `SupportedLanguage` list (default Urdu);
  - a sample text textarea (prefilled with 2 short dialogue paragraphs);
  - an optional glossary textarea (prefilled with `Haruka (f) → Haruka` and `Sota (m) → Sota`).
- A **"Run test"** button that sends the **current unsaved form values** as `draft`.
- The result shows:
  - success or failure;
  - the model used and the latency;
  - the translated paragraphs (with `dir="rtl"` automatically for Urdu and Arabic);
  - the validation errors, if any;
  - collapsible "Final system prompt sent" and "Raw response" panels.

**Footer:**

- **Save changes**, disabled when nothing changed. If the server returns a model-access error, show it in a confirm dialog with **"Save anyway"**, which resends with `force: true`.
- **Reset to defaults**, with a confirm dialog.
- **History**, a modal listing the last 10 versions, each with a "Restore" button.
- Show "Unsaved changes" when the form is dirty, and warn before switching tabs or closing the card.

**Also in `AdminTranslateCodesTab.tsx`:** remove the hardcoded `(Kira stealth-tinsel-alpha)` text in both places. The poop note must show `(Kira ${engineStatus.engineModels?.poop || ''})`, and the other engines should use their live models from `engineModels` too.

---

## Part 5 — Checkpoint

If AI Studio's context gets tight, implement Parts 0–4 first, verify them, and then continue with Part 6. Otherwise do everything in one go.

---

## Part 6 — Custom translation engines (add new APIs from the admin panel)

The admin must be able to add, edit, test, enable or disable, and delete **new translation engines** without code changes. One example is the `https://100milionseek.top/v1` DeepSeek proxy, which uses model `deepseek-v4.1-flash-free`.

A custom engine reuses the **Poop JSON-batch pipeline**, because it is provider-neutral, validated, and resumable. That pipeline is `runKiraBookTranslation`, together with `buildKiraUserPrompt`, `validateAndParseKiraBatch`, `callKiraWithRetry`, and the single-paragraph fallback.

### 6.1 Engine ids, types and DB migration

1. **Engine ids.** Custom engine ids are `custom_<slug>`. The slug is 3–24 characters from `[a-z0-9_]`, is generated from the admin name, must be unique, and can **never** be changed after creation.
   - In `server/translate.ts`:
     ```ts
     type BuiltInTier = 'pro' | 'lite_pro' | 'lite_max' | 'spitze' | 'bunny' | 'poop';
     export type EngineTier = BuiltInTier | `custom_${string}`;
     ```
   - Add these helpers:
     - `isCustomTier(t)`;
     - `isBuiltInTier(t)`;
     - `isJsonPipelineTier(t)` (true for `'poop'` and for any custom tier);
     - `getTierPublicLabel(t)` (built-in: `TIER_PUBLIC_LABELS`; custom: the engine's public name; unknown or deleted: `'Engine'`);
     - `getTierAdminLabel(t)`;
     - `parseTierInput(raw): EngineTier | null` (accepts built-in ids, or custom ids that **exist**).
   - Replace **every** direct `TIER_PUBLIC_LABELS[...]` and `ADMIN_TIER_LABELS[...]` lookup with these helpers. Known places are lines ~516, ~645 and ~4656–4657.
   - Replace the ternary chain in `POST /codes` (~line 4710) with `parseTierInput`. An unknown or disabled custom engine returns 400.
2. **Routing to the JSON pipeline.** Everywhere the code checks `tier === 'poop'` to choose the Kira pipeline, use `isJsonPipelineTier(tier)` instead. Known places:
   - `generateBookContextPass1` (~1951);
   - `enrichGlossaryForChapter` (~2095: custom engines skip enrichment, the same as poop);
   - `runWithAutoResume` (~2900, ~2927, ~2978);
   - inside `runKiraBookTranslation` (~2611).

   Do **not** change the daily free Poop key logic (`claimOrGetDailyPoopKey`, the cooldowns). It stays Poop-only.
3. **SQLite migration (`server/db.ts`).** The `CHECK (tier IN (...))` on `translate_access_codes.tier` and `translate_jobs.engine_tier` would reject custom ids.
   - Extend the existing safe table-rebuild migration (~line 564). Its trigger must also fire when the table SQL does not contain `custom_`.
   - The new constraint is:
     ```sql
     CHECK (tier IN ('pro','lite_pro','lite_max','spitze','bunny','poop') OR tier GLOB 'custom_[a-z0-9_]*')
     ```
     and the same for `engine_tier`, which also allows NULL.
   - Update the `CREATE TABLE` statements (~497 and ~523) the same way.
   - Keep the data, and keep the `PRAGMA foreign_keys` handling exactly like the existing migration.
   - The Postgres schema (`src/db/schema.ts`) uses plain `text`, so nothing needs to change there.
4. **Frontend types.** In `AdminTranslateCodesTab.tsx` and `AITranslateStudio.tsx`, widen the tier union types to `string`, or to `` `custom_${string}` `` plus the built-ins. The studio already shows `tierLabel` and `engineTierLabel` from the server, so users only ever see the public name.

### 6.2 Custom engine config and storage (new file `server/customEngines.ts`)

```ts
export type CustomProviderType = 'openai_compatible' | 'anthropic' | 'gemini';

export interface CustomEngine {
  id: string;                    // custom_<slug>, immutable
  adminName: string;             // shown in admin only, e.g. "DeepSeek via 100milionseek"
  publicName: string;            // shown to users, e.g. "Rocket🚀 (beta)"; 1–40 chars; must not contain the provider/model name (soft warning only)
  description: string;           // admin notes, max 500
  status: 'draft' | 'live' | 'disabled';
  provider: CustomProviderType;
  baseUrl: string;               // e.g. https://100milionseek.top/v1
  keys: Array<{ id: string; label: string; encrypted: string; last4: string; enabled: boolean; addedAt: string;
                lastUsedAt: string | null; lastError: string | null; disabledUntil: number | null }>;
  keyStrategy: 'failover' | 'round_robin';
  model: string;                 // required
  fallbackModels: string[];      // max 6
  stream: boolean;               // default true
  jsonMode: boolean;             // send response_format {type:'json_object'} (openai_compatible only); default false; auto-retry without it on a 400 that mentions response_format
  temperature: number | null;    // default 0.3; auto-retry without it on a 400 that mentions temperature
  maxTokens: number | null;      // null = don't send
  reasoningEffort: 'low' | 'medium' | 'high' | null; // null = don't send; auto-retry without it on a 400 that mentions reasoning
  stripThinking: boolean;        // default true: remove <think>…</think> from content, and ignore reasoning_content / thinking chunks
  extraHeaders: Record<string, string>;    // e.g. HTTP-Referer, X-Title; max 10; the Authorization header cannot be overridden
  extraBody: Record<string, unknown>;      // e.g. {"top_p":0.9}; keys model, messages, stream and response_format are rejected
  concurrency: number;           // 1–8, default 2
  batchParagraphs: number;       // 1–5, default 3
  batchMaxChars: number;         // 500–4000, default 2000
  connectTimeoutMs: number;      // default 30000
  totalTimeoutMs: number;        // default 300000
  maxRetries: number;            // 1–6, default 3
  requestsPerMinute: number | null;   // client-side limiter shared by all jobs of this engine
  dailyRequestCap: number | null;     // engine stops (jobs pause with a clear message) when the cap is reached; resets at 00:00 Asia/Karachi
  translationPrompt: string;     // '' = Poop default template (Part 1, with the 4b fix)
  glossaryPrompt: string;        // '' = Poop default Pass-1 prompt
  createdAt: string; updatedAt: string; updatedBy: string | null;
}
```

**Storage:**

- `platform_settings` key `translate_custom_engine_<id>` holds the JSON for one engine.
- Key `translate_custom_engines_index` holds a JSON array of ids, in display order.
- History is kept in `translate_custom_engine_<id>_history` (last 10 versions; **key material is excluded from history**).
- Every write calls `persistPlatformSettingKeyToCloudBg` for each changed key.
- Add this engine data to the `refreshEngineConfigFromCloud()` 30-second refresh (Part 1), so all Cloud Run instances see new engines.

**API key encryption (required):**

- Never store a provider key in plain text. Use AES-256-GCM with a random 12-byte IV, stored as `v1:<iv b64>:<tag b64>:<cipher b64>`.
- The encryption key is SHA-256 of `process.env.ENGINE_SECRETS_KEY`. If that is not set, it falls back to SHA-256 of `'engine-keys:' + internal_session_secret` (read the same way as `server/auth.ts`).
- Decrypt only in memory, right before a request.
- Store `last4` for display.
- **No API response, log, error message, history entry or test result may ever contain a full key.** Logs must mask keys as `abcd…wxyz`. Also scrub any key that a provider echoes inside an error body.

**Validation on create and update** (return HTTP 400 with clear English messages):

- **Base URL:**
  - `https:` only (`http://localhost` is allowed only when `NODE_ENV !== 'production'`);
  - no credentials inside the URL;
  - no IP literals in private, loopback, link-local or metadata ranges (10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, ::1, fc00::/7);
  - DNS-resolve the host and reject private results (SSRF protection);
  - normalize the URL the same way as `resolveKiraEndpointUrl`. For `openai_compatible`, a URL ending in `/v1` gets `/chat/completions` added, and a URL already ending in `/chat/completions` is kept.
- At least 1 enabled key before the status can be `live`.
- A model is required. Model names follow the Part 1 rule.
- Prompts are at most 12,000 characters.
- `publicName` must be unique across built-in and custom engines.

### 6.3 Provider adapters (new file `server/customEngineClient.ts`)

Export `callCustomEngineOnce({ engine, model, systemPrompt, userPrompt, controller, keyOverride? })`, which returns `{ content, usage?, keyId, latencyMs }`. Model it on `callKiraStreamingOnce`: the same connect and total timeouts, pause/cancel checks, an SSE parser that tolerates `data:` frames, `[DONE]`, comment lines and `error` frames, and a fallback to a non-stream JSON body when the response is not `text/event-stream`.

| Provider | Request | Content path |
|---|---|---|
| `openai_compatible` | POST `<baseUrl normalized>/chat/completions`. Headers: `Authorization: Bearer <key>` and `User-Agent: aistudio-build`. Body: `{ model, stream, messages:[system,user], temperature?, max_tokens?, reasoning_effort?, response_format?, ...extraBody }` | `choices[0].delta.content` / `choices[0].message.content` (ignore `reasoning_content`) |
| `anthropic` | POST `<baseUrl>/v1/messages`. Headers: `x-api-key`, `anthropic-version: 2023-06-01`. Body: `{ model, system, messages:[{role:'user',content}], max_tokens: maxTokens ?? 8192, temperature?, stream }` | SSE `content_block_delta` → `delta.text`; non-stream `content[].text` |
| `gemini` | POST `<baseUrl or https://generativelanguage.googleapis.com/v1beta>/models/<model>:generateContent` (stream: `:streamGenerateContent?alt=sse`). Header: `x-goog-api-key`. Body: `{ systemInstruction:{parts:[{text}]}, contents:[{role:'user',parts:[{text}]}], generationConfig:{ temperature?, maxOutputTokens? } }` | `candidates[0].content.parts[].text` |

**Error handling and key/model failover** (classify every failure):

- **401 / 403 / invalid key:**
  - Mark that key with `disabledUntil = now + 30 min` and `lastError` = a short scrubbed message.
  - Immediately try the next enabled key.
  - If **no** keys are left, throw `CustomEngineFatalError("<publicName> API key(s) are invalid or unauthorized")`.
  - The running job goes to **paused** (not failed), the admin sees the reason in the admin panel, and the user sees "Engine temporarily unavailable — your progress is saved."
- **Model errors** (403/404 with `model_not_allowed`, `model_not_found`, "does not exist", "No endpoints found"): mark that model blocked for 10 minutes for this engine and try the next fallback model. When all models are blocked, raise the same fatal error with the provider's message, for example "Allowed models: …".
- **429 / 503 / "busy" / "overloaded" / 5xx / network / timeout / stream "terminated":**
  - Wait (honour a `Retry-After` header, or parse "try again in Xs"), with exponential backoff 2s, 6s, 15s, 30s plus jitter, capped at 60s.
  - Retry up to `maxRetries`.
  - With `round_robin`, or with failover when several keys exist, rotate keys on 429.
  - When rate limits keep repeating, temporarily reduce this engine's effective concurrency by 1 (minimum 1) for 5 minutes. This is adaptive concurrency.
- **400 rejecting an optional parameter** (`temperature`, `reasoning_effort`, `response_format`, `max_tokens`): retry once without that parameter, and remember it for this engine in memory for 1 hour.
- **Malformed or invalid JSON output:** use the existing Poop path: retry with the stricter directive, then the single-paragraph fallback. Paragraphs that still fail are marked failed, exactly like Poop does today.
- **Daily cap reached / engine disabled or deleted mid-job:** the job pauses with a clear message, and resumes automatically once the engine is live again (or when the admin switches the job's code to another engine).

**Usage tracking:** keep per-engine counters in `platform_settings` key `translate_custom_engine_<id>_stats`, flushed at most every 60 s:

- requests today / total;
- failures by class;
- average latency;
- prompt and completion tokens (when `usage` is returned);
- the last 20 errors (with time, class, HTTP status, and a scrubbed message of up to 300 characters);
- the date the counters were last reset.

### 6.4 Pipeline wiring

- Generalize `runKiraBookTranslation` into `runJsonBatchTranslation({ ..., engine: JsonEngineRuntime })`. `JsonEngineRuntime` provides the following:
  - `callOnce(systemPrompt, userPrompt, controller)`;
  - `concurrency`;
  - `batchParagraphs`;
  - `batchMaxChars`;
  - `maxRetries`;
  - `buildSystemPrompt(src, tgt, glossaryText)`;
  - `glossarySystemPrompt(tgt)`;
  - `label`.
- Two factories create it:
  - **`kiraRuntime()`:** today's Kira behaviour, with the batch values unchanged (3 paragraphs, 2000 characters, Kira concurrency, `callKiraWithRetry` retry counts).
  - **`customRuntime(engine)`:** all values come from the custom engine config.
- `generateBookContextPass1` uses the runtime's `callOnce` plus its glossary prompt for any JSON-pipeline tier.
- Poop's output must stay identical: the same prompts, batch sizes, retries and validation.
- Prompt placeholders and the **locked JSON format block** work exactly as in Part 1 for Poop. A custom engine can edit only its own style and rules prompt. The JSON rule 8 and the glossary block are always appended by code.
- The validator (`validateAndParseKiraBatch`) is used unchanged, including the script-ratio and preamble checks. It must receive the job's real target and source language.

### 6.5 Admin API (under `/api/khuljasimsim/translate/custom-engines`, admin only)

| Method & path | Purpose |
|---|---|
| `GET /` | List engines (keys shown only as `{id,label,last4,enabled,lastUsedAt,lastError,disabledUntil}`), plus stats, `activeJobs` count, and `liveCodes` count |
| `GET /presets` | Returns the preset list (see 6.6) |
| `POST /` | Create (body: config + `keys:[{label, value}]`). The status starts as `draft` |
| `PUT /:id` | Update the config (keys are not included; use the key routes). When the model or base URL changes and `force` is not set, run the quick access check from Part 3 and reject on auth or model errors, offering "Save anyway" |
| `POST /:id/keys` | Add a key `{label, value}`; it is verified with a quick check unless `force` |
| `PATCH /:id/keys/:keyId` | Rename, enable/disable, or clear `disabledUntil` |
| `DELETE /:id/keys/:keyId` | Remove a key (blocked if it is the last enabled key of a `live` engine) |
| `POST /:id/status` | `{status:'draft'|'live'|'disabled'}`. Going to `live` requires a successful test in the last 24 h (or `force`) |
| `POST /:id/test-connection` | Fetch the models list (openai_compatible: GET `/models`; gemini: list models; anthropic: GET `/v1/models`), plus a 1-message call per enabled key. Returns per-key OK/error, the model list, latency, and whether the chosen model works |
| `POST /:id/test` | Sample translation: the same contract as the Part 3 test endpoint, using the real `runJsonBatchTranslation` single-batch path, a `draft` override, and the same limits. Stores `lastTestAt` and `lastTestOk` |
| `GET /:id/history`, `POST /:id/restore` | Same as Part 3 |
| `POST /:id/duplicate` | Clone the config without keys, as a new draft |
| `DELETE /:id` | Blocked (HTTP 409 with counts) while there are running or paused jobs or unredeemed live codes for it; the error tells the admin to disable the engine instead. On success, keep old jobs readable: their label falls back to the stored public name in `translate_custom_engine_<id>_tombstone` |
| `POST /:id/stats/reset` | Reset the counters |

All mutating routes must write an audit line: who, when, what changed (never key values).

### 6.6 Presets

Selecting a preset only pre-fills the base URL, provider and suggested models. The admin still enters the key.

| Preset | Provider | Base URL | Suggested model |
|---|---|---|---|
| Kira AI | openai_compatible | `https://kiraai.vn/api/v1` | `subq-savant-1.4` |
| DeepSeek (official) | openai_compatible | `https://api.deepseek.com/v1` | `deepseek-chat` |
| 100milionseek (DeepSeek proxy) | openai_compatible | `https://100milionseek.top/v1` | `deepseek-v4.1-flash-free` (concurrency 1, maxRetries 6) |
| OpenRouter | openai_compatible | `https://openrouter.ai/api/v1` | (empty; use Load models) + headers `HTTP-Referer: https://p2pchats.ai.studio`, `X-Title: p2p chats` |
| Groq | openai_compatible | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| OpenAI | openai_compatible | `https://api.openai.com/v1` | (empty) |
| Mistral | openai_compatible | `https://api.mistral.ai/v1` | `mistral-large-latest` |
| Together AI | openai_compatible | `https://api.together.xyz/v1` | (empty) |
| Anthropic | anthropic | `https://api.anthropic.com` | (empty) |
| Google Gemini | gemini | `https://generativelanguage.googleapis.com/v1beta` | (empty) |
| Custom (OpenAI-compatible) | openai_compatible | (empty) | (empty) |

### 6.7 Admin UI

In the **"Translation Engines"** tab from Part 4, add a section **"Custom engines"** below the built-in cards, with an **"+ Add engine"** button.

**The "Add engine" wizard** is a modal or a full-width card with these steps:

1. **Preset & names:** preset dropdown, admin name, public name (with a live preview of how users see it, and a warning if it contains a provider or model name), and description.
2. **Connection:**
   - provider type and base URL;
   - API keys: a list where each key has a label and a password-type input, with "+ Add another key"; key strategy;
   - a **"Test connection"** button showing per-key ✅/❌ and the provider's message.
3. **Model:**
   - a model input with a datalist filled from Test connection or "Load models";
   - fallback models;
   - toggles: Streaming, JSON mode, Strip thinking;
   - temperature, max tokens, reasoning effort (None / Low / Medium / High).
4. **Prompts:** the same editors as Part 4 (translation prompt + Advanced glossary prompt), placeholders help, the locked-format preview, and "Load default into editor".
5. **Limits & advanced:**
   - concurrency, paragraphs per batch, max characters per batch;
   - timeouts, max retries, requests per minute, daily request cap;
   - extra headers and extra body as key/value editors (with validation messages).
6. **Test & publish:** the sample-translation test panel from Part 4, then "Save as draft" or "Publish (Live)". Publishing is disabled until a test has passed, unless the admin confirms "Publish anyway".

**Each custom engine card shows:**

- the public name, admin name, status badge (Draft / Live / Disabled), and a model chip;
- key chips (`label ••••last4`, green / red / paused with a tooltip showing `lastError`);
- today's requests, cap, failure rate and average latency;
- active jobs and live codes;
- buttons: Edit (opens the wizard pre-filled), Test, Enable/Disable, Duplicate, History, Delete (with a confirm dialog; show the 409 reason if blocked);
- a collapsible **"Recent errors"** list (the last 20).

**Access codes tab:** the tier dropdown in `AdminTranslateCodesTab.tsx` must load engines from the server (`GET /api/khuljasimsim/translate/engines` should now also return custom engines with `status`). Show built-ins first, then **live** custom engines as `<publicName> (<adminName>)`. Draft and disabled engines appear greyed out with "(not live)" and cannot be selected for new codes. The code list renders custom tiers with their admin label.

**Users never see:** provider, model, base URL, admin name or keys. They only see `publicName` (via `tierLabel` / `engineTierLabel`).

### 6.8 Security & robustness checklist (must hold)

- All custom-engine routes use `requireAdmin`. The test endpoints are rate-limited.
- No key value appears in any response, log, Cloud SQL plain column, history, error or the browser bundle. Search the built JS and server logs for a test key to confirm.
- SSRF guard: re-check DNS on every request (not only on save), because DNS rebinding is possible.
- Request bodies are capped at 1 MB. The provider response is capped at 5 MB; abort if it is larger.
- The engine registry is reloaded from SQLite on each job start and each batch (cheap), so admin changes apply to the next batch.
- On server boot, running or paused jobs on custom engines resume like the others (`resumeInterruptedTranslateJobsOnBoot`). If their engine is missing or disabled, they stay paused with the message above.
- Concurrency limiters are **per engine and global across jobs**. Two big books on the same custom engine must not exceed its `concurrency` or `requestsPerMinute`.

---

## Part 7 — Acceptance checklist (verify all before finishing)

**Built-in engines (Parts 0–4):**

1. With nothing saved, a Pro, Spitze, Bunny or Poop translation sends **exactly** the same system prompts as before (unit test passes). Poop uses `subq-savant-1.4`. The only prompt difference is the German „…“ fix (4b).
2. Change the Poop model to `stealth-tinsel-alpha` and click Save. A 400 error appears ("Model not allowed… Allowed models: subq-savant-1.4"). "Save anyway" works. Change the model back and Save; it succeeds.
3. Edit the Poop translation prompt (for example, add "Use very simple everyday Urdu"), click Run test, and confirm the output changes. The JSON still validates and the locked block appears at the end of "Final system prompt sent".
4. Save, restart the server, and confirm the custom prompt and model are still applied (they come from Cloud SQL).
5. Change `KIRA_API_KEY` in the API Keys tab, restart, and confirm the new key is still in use (the Part 0 fix).
6. History shows the versions, and Restore works. Reset brings the "Default" badge back.
7. No public endpoint or user page shows a model name, a provider name, or a prompt. All new routes return 401/403 for non-admins.
8. The UI is fully in English, with no console errors, and works on mobile width.
9. `npm run lint` and the build pass.

**Custom engines (Part 6):**

10. Add an engine using the **100milionseek** preset with model `deepseek-v4.1-flash-free`.
    - Test connection: ✅.
    - Sample test in Urdu and German: valid JSON, with German using „…“.
    - Publish, then create an access code for it.
    - Redeem the code in the user studio and translate a small EPUB end to end. The studio shows only the public name.
11. Add a second key that is invalid. With `failover`, the job continues on the good key, and the bad key shows red with its error.
12. Disable all keys. The running job pauses with "Engine temporarily unavailable", and resumes after a key is re-enabled.
13. Simulate 503/429 (for example with a mock base URL in dev). Backoff and retries happen, and the job does not fail.
14. Restart the server mid-job. The job resumes on the custom engine, and the engine and its keys survive (Cloud SQL).
15. Deleting an engine that has live codes or jobs returns 409. Disable works instead.
16. The SQLite migration keeps all existing codes and jobs, and new `custom_*` rows insert without CHECK errors.
17. Poop, Pro, Spitze, Bunny and Lite Max behave exactly as before (regression check).
18. `npm run lint` and the build pass, there are no TypeScript errors, and the UI is English-only.
