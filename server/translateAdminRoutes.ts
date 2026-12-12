import express from 'express';
import { db } from './db.ts';
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import {
  type ConfigurableEngine,
  type EngineConfig,
  getEngineConfig,
  saveEngineConfig,
  resetEngineConfig,
  getEngineHistory,
  restoreEngineVersion,
  getDefaultTranslationPrompt,
  getDefaultGlossaryPrompt,
  getLockedFormatPreview,
  buildEngineSystemPrompt,
  validateEngineConfigPartial,
} from './translateEngineConfig.ts';
import {
  listCustomEngines,
  getCustomEngine,
  createCustomEngine,
  updateCustomEngine,
  addCustomEngineKey,
  updateCustomEngineKey,
  deleteCustomEngineKey,
  setCustomEngineStatus,
  deleteCustomEngine,
  duplicateCustomEngine,
  getCustomEngineHistory,
  restoreCustomEngineVersion,
  getCustomEngineStats,
  resetCustomEngineStats,
  ENGINE_PRESETS,
  type CustomEngine,
  decryptApiKey,
  maskApiKey,
  scrubSecretsFromString,
  validateAndNormalizeEngineUrl,
  discoverModelsForProvider,
  clearCustomEngineKeyCooldowns,
} from './customEngines.ts';
import { callCustomEngineOnce, clearEngineTransientCaches } from './customEngineClient.ts';
import {
  type SupportedLanguage,
  SUPPORTED_LANGUAGES,
  sanitizeTranslatedInlineHtml,
} from './epub.ts';
import { GoogleGenAI } from '@google/genai';
import {
  getFirstKiraApiKey,
  getAllKiraApiKeys,
  getFirstNovaApiKey,
  getAllNovaApiKeys,
} from './kiraKeyPool.ts';

// In-memory rate limiting and active test tracking for admin test endpoints
const activeTestAdmins = new Set<string>();
const adminTestTimestamps = new Map<string, number[]>();

function checkAdminTestRateLimit(adminKey: string): void {
  if (activeTestAdmins.has(adminKey)) {
    throw new Error('A translation test is already running. Please wait for it to complete.');
  }

  const now = Date.now();
  let timestamps = adminTestTimestamps.get(adminKey) || [];
  timestamps = timestamps.filter((t) => now - t < 10 * 60 * 1000); // 10 minutes window

  if (timestamps.length >= 20) {
    throw new Error('Test rate limit reached (maximum 20 tests per 10 minutes). Please try again shortly.');
  }

  timestamps.push(now);
  adminTestTimestamps.set(adminKey, timestamps);
}

function parseBlocks(raw: string, count: number): { outputs: string[]; errors: string[] } {
  const outputs: string[] = [];
  const errors: string[] = [];
  for (let idx = 1; idx <= count; idx += 1) {
    const re = new RegExp(`\\[\\[${idx}\\]\\]([\\s\\S]*?)\\[\\[\\/${idx}\\]\\]`, 'i');
    const match = raw.match(re);
    if (match && match[1]?.trim()) {
      outputs.push(match[1].trim());
    } else {
      errors.push(`Missing translated block for [[${idx}]]`);
    }
  }
  return { outputs, errors };
}

// --------------------------------------------------------------------------
// Built-in Engines Router
// --------------------------------------------------------------------------

export function createEnginesRouter(deps: {
  getKiraModelId: () => string;
  getKiraReasoningEffort: () => string;
  getKiraConcurrency: () => number;
  resolveKiraEndpointUrl: () => string;
  getKiraCredentials: () => { apiKey: string; endpointUrl: string };
  callKiraStreamingOnce: (p: { systemPrompt: string; userPrompt: string; controller: { paused: boolean; cancelled: boolean }; draftOverride?: Partial<EngineConfig> }) => Promise<string>;
  getNovaModelId: () => string;
  getNovaReasoningEffort: () => string;
  getNovaConcurrency: () => number;
  resolveNovaEndpointUrl: () => string;
  getNovaCredentials: () => { apiKey: string; endpointUrl: string };
  callNovaStreamingOnce: (p: { systemPrompt: string; userPrompt: string; controller: { paused: boolean; cancelled: boolean }; draftOverride?: Partial<EngineConfig> }) => Promise<string>;
  validateAndParseKiraBatch: (raw: string, items: { id: string; sourceText: string }[], tgt: SupportedLanguage, src?: string) => { ok: boolean; translations: Map<string, string>; invalidReasons: Map<string, string>; reason: string };
  buildKiraUserPrompt: (p: { targetLanguage: SupportedLanguage; continuity: { source: string; translated: string }[]; items: { id: string; text: string }[] }) => string;
  callGemini: (p: { tier: 'pro' | 'lite_pro'; systemInstruction: string; prompt: string; controller: { paused: boolean; cancelled: boolean }; draftOverride?: Partial<EngineConfig> }) => Promise<string>;
  callGroqTranslate: (p: { systemInstruction: string; prompt: string; controller: { paused: boolean; cancelled: boolean }; draftOverride?: Partial<EngineConfig> }) => Promise<string>;
  callA2AgentDeepSeek: (p: { systemInstruction: string; prompt: string; controller: { paused: boolean; cancelled: boolean }; draftOverride?: Partial<EngineConfig> }) => Promise<string>;
  getGeminiClient: () => GoogleGenAI;
}): express.Router {
  const router = express.Router();

  const BUILTIN_TIERS: Array<{ tier: ConfigurableEngine | 'lite_max'; publicName: string; adminLabel: string }> = [
    { tier: 'pro', publicName: 'Pro', adminLabel: 'Pro (Gemini Hydrogen)' },
    { tier: 'lite_pro', publicName: 'Lite Pro', adminLabel: 'Lite Pro (Gemini Flash-Lite)' },
    { tier: 'spitze', publicName: 'Spitze', adminLabel: 'Spitze (Groq 2nd Key)' },
    { tier: 'bunny', publicName: 'Bunny', adminLabel: 'Bunny (A2Agent DeepSeek)' },
    { tier: 'nova', publicName: 'Nova', adminLabel: 'Nova (SubQ AI · Free Daily Active)' },
    { tier: 'poop', publicName: 'Poop💩 (beta)', adminLabel: 'Poop💩 (beta) (Kira · Free OFF)' },
    { tier: 'lite_max', publicName: 'Lite Max', adminLabel: 'Lite Max (DeepL API)' },
  ];

  function getEngineObject(tier: ConfigurableEngine | 'lite_max') {
    const meta = BUILTIN_TIERS.find((t) => t.tier === tier) || {
      tier,
      publicName: tier,
      adminLabel: tier,
    };

    if (tier === 'lite_max') {
      return {
        tier: 'lite_max',
        publicName: 'Lite Max',
        adminLabel: 'Lite Max (DeepL API)',
        configurable: false,
        keyConfigured: Boolean(process.env.DEEPL_API_KEY?.trim()),
        config: null,
        effective: {
          model: 'DeepL API (Neural)',
          temperature: null,
          reasoningEffort: null,
          concurrency: null,
          fallbackModels: [],
          allowAutoDiscovery: false,
        },
        defaultTranslationPrompt: '',
        defaultGlossaryPrompt: '',
        lockedFormatPreview: 'DeepL preserves HTML structure directly without prompt formatting.',
        placeholders: [],
      };
    }

    const cfg = getEngineConfig(tier);
    let keyConfigured = false;
    let defaultModel = '';

    if (tier === 'pro') {
      keyConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
      defaultModel = 'gemini-4-hydrogen';
    } else if (tier === 'lite_pro') {
      keyConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
      defaultModel = 'gemini-3.1-flash-lite';
    } else if (tier === 'spitze') {
      keyConfigured = Boolean(process.env.GROQ_TRANSLATE_API_KEY?.trim());
      defaultModel = 'llama-3.3-70b-versatile';
    } else if (tier === 'bunny') {
      keyConfigured = Boolean(process.env.A2AGENT_API_KEY?.trim());
      defaultModel = 'deepseek-chat';
    } else if (tier === 'poop') {
      keyConfigured = Boolean(
        getFirstKiraApiKey() &&
          (process.env.KIRA_API_URL?.trim() || process.env.KIRA_BASE_URL?.trim())
      );
      defaultModel = deps.getKiraModelId();
    } else if (tier === 'nova') {
      keyConfigured = Boolean(getFirstNovaApiKey());
      defaultModel = deps.getNovaModelId();
    }

    return {
      tier,
      publicName: meta.publicName,
      adminLabel: meta.adminLabel,
      configurable: true,
      keyConfigured,
      config: cfg,
      effective: {
        model: cfg.model || defaultModel,
        temperature:
          cfg.temperature ??
          (tier === 'poop' || tier === 'nova' ? 0.3 : tier === 'pro' || tier === 'lite_pro' ? null : 0.35),
        reasoningEffort:
          tier === 'poop'
            ? deps.getKiraReasoningEffort()
            : tier === 'nova'
              ? deps.getNovaReasoningEffort()
              : null,
        concurrency:
          tier === 'poop'
            ? deps.getKiraConcurrency()
            : tier === 'nova'
              ? deps.getNovaConcurrency()
              : null,
        fallbackModels: cfg.fallbackModels,
        allowAutoDiscovery: cfg.allowAutoDiscovery,
      },
      defaultTranslationPrompt: getDefaultTranslationPrompt(tier),
      defaultGlossaryPrompt: getDefaultGlossaryPrompt(tier),
      lockedFormatPreview: getLockedFormatPreview(tier),
      placeholders: ['{{sourceLanguage}}', '{{targetLanguage}}', '{{honorifics}}', '{{glossary}}'],
    };
  }

  // GET /engines
  router.get('/', (_req, res) => {
    const list = BUILTIN_TIERS.map((b) => getEngineObject(b.tier));
    const customEngines = listCustomEngines().map((eng) => ({
      id: eng.id,
      publicName: eng.publicName,
      adminName: eng.adminName,
      status: eng.status,
      model: eng.model,
    }));
    res.json({ engines: list, customEngines });
  });

  // PUT /engines/:tier
  router.put('/:tier', async (req, res) => {
    const tier = req.params.tier as ConfigurableEngine;
    if (tier === 'lite_max' as unknown) {
      res.status(400).json({ error: 'DeepL has no model or prompt settings.' });
      return;
    }
    const valid = ['pro', 'lite_pro', 'spitze', 'bunny', 'poop', 'nova'];
    if (!valid.includes(tier)) {
      res.status(400).json({ error: 'Unknown translation engine tier.' });
      return;
    }

    const body = (req.body || {}) as Partial<EngineConfig> & { force?: boolean };

    try {
      validateEngineConfigPartial(tier, body);
    } catch (valErr) {
      res.status(400).json({ error: valErr instanceof Error ? valErr.message : String(valErr) });
      return;
    }

    const currentCfg = getEngineConfig(tier);
    const candidateModel = body.model !== undefined ? body.model.trim() : currentCfg.model;

    // Quick access check if model changed and force !== true
    if (candidateModel && candidateModel !== currentCfg.model && !body.force) {
      try {
        const timeoutAbort = new AbortController();
        const timer = setTimeout(() => timeoutAbort.abort(), 20_000);

        if (tier === 'poop' || tier === 'nova') {
          const { apiKey, endpointUrl } =
            tier === 'nova' ? deps.getNovaCredentials() : deps.getKiraCredentials();
          const checkRes = await fetch(endpointUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: candidateModel,
              messages: [{ role: 'user', content: 'Reply with OK' }],
              max_tokens: 5,
            }),
            signal: timeoutAbort.signal,
          });
          clearTimeout(timer);
          if (!checkRes.ok) {
            const errText = await checkRes.text().catch(() => '');
            res.status(400).json({
              error: `Model access check failed. Provider said: ${errText.slice(0, 300) || `HTTP ${checkRes.status}`}`,
              modelAccessFailed: true,
            });
            return;
          }
        } else if (tier === 'pro' || tier === 'lite_pro') {
          const ai = deps.getGeminiClient();
          await ai.models.generateContent({
            model: candidateModel,
            contents: 'Reply with OK',
          });
          clearTimeout(timer);
        } else if (tier === 'spitze') {
          const apiKey = process.env.GROQ_TRANSLATE_API_KEY?.trim() || '';
          const checkRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: candidateModel,
              messages: [{ role: 'user', content: 'Reply with OK' }],
              max_tokens: 5,
            }),
            signal: timeoutAbort.signal,
          });
          clearTimeout(timer);
          if (!checkRes.ok) {
            const errText = await checkRes.text().catch(() => '');
            res.status(400).json({
              error: `Model access check failed. Provider said: ${errText.slice(0, 300) || `HTTP ${checkRes.status}`}`,
              modelAccessFailed: true,
            });
            return;
          }
        } else if (tier === 'bunny') {
          const apiKey = process.env.A2AGENT_API_KEY?.trim() || '';
          const checkRes = await fetch('https://api.a2agent.me/v1/chat/completions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: candidateModel,
              messages: [{ role: 'user', content: 'Reply with OK' }],
              max_tokens: 5,
            }),
            signal: timeoutAbort.signal,
          });
          clearTimeout(timer);
          if (!checkRes.ok) {
            const errText = await checkRes.text().catch(() => '');
            res.status(400).json({
              error: `Model access check failed. Provider said: ${errText.slice(0, 300) || `HTTP ${checkRes.status}`}`,
              modelAccessFailed: true,
            });
            return;
          }
        }
      } catch (checkErr) {
        const msg = checkErr instanceof Error ? checkErr.message : String(checkErr);
        res.status(400).json({
          error: `Model access check failed: ${msg.slice(0, 300)}`,
          modelAccessFailed: true,
        });
        return;
      }
    }

    try {
      saveEngineConfig(tier, body, 'admin');
      if (tier === 'poop' && body.model !== undefined) {
        const nextKiraModel = body.model.trim();
        process.env.KIRA_MODEL = nextKiraModel;
        const nowIso = new Date().toISOString();
        db.prepare(
          'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
        ).run('app_secret_KIRA_MODEL', nextKiraModel, nowIso);
        persistPlatformSettingKeyToCloudBg('app_secret_KIRA_MODEL');
      } else if (tier === 'nova' && body.model !== undefined) {
        const nextNovaModel = body.model.trim();
        process.env.NOVA_MODEL = nextNovaModel;
        const nowIso = new Date().toISOString();
        db.prepare(
          'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
        ).run('app_secret_NOVA_MODEL', nextNovaModel, nowIso);
        persistPlatformSettingKeyToCloudBg('app_secret_NOVA_MODEL');
      }
      res.json({ ok: true, engine: getEngineObject(tier) });
    } catch (saveErr) {
      res.status(400).json({ error: saveErr instanceof Error ? saveErr.message : String(saveErr) });
    }
  });

  // POST /engines/:tier/reset
  router.post('/:tier/reset', (req, res) => {
    const tier = req.params.tier as ConfigurableEngine;
    if (tier === 'lite_max' as unknown) {
      res.status(400).json({ error: 'DeepL has no model or prompt settings.' });
      return;
    }
    resetEngineConfig(tier, 'admin');
    if (tier === 'poop') {
      process.env.KIRA_MODEL = '';
      const nowIso = new Date().toISOString();
      db.prepare(
        'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      ).run('app_secret_KIRA_MODEL', '', nowIso);
      persistPlatformSettingKeyToCloudBg('app_secret_KIRA_MODEL');
    } else if (tier === 'nova') {
      process.env.NOVA_MODEL = '';
      const nowIso = new Date().toISOString();
      db.prepare(
        'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      ).run('app_secret_NOVA_MODEL', '', nowIso);
      persistPlatformSettingKeyToCloudBg('app_secret_NOVA_MODEL');
    }
    res.json({ ok: true, engine: getEngineObject(tier) });
  });

  // GET /engines/:tier/history
  router.get('/:tier/history', (req, res) => {
    const tier = req.params.tier as ConfigurableEngine;
    const history = getEngineHistory(tier);
    res.json({ history });
  });

  // POST /engines/:tier/restore
  router.post('/:tier/restore', (req, res) => {
    const tier = req.params.tier as ConfigurableEngine;
    const { index } = (req.body || {}) as { index?: number };
    if (typeof index !== 'number') {
      res.status(400).json({ error: 'History index is required.' });
      return;
    }
    try {
      restoreEngineVersion(tier, index, 'admin');
      res.json({ ok: true, engine: getEngineObject(tier) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // GET /engines/:tier/models
  router.get('/:tier/models', async (req, res) => {
    const tier = req.params.tier as ConfigurableEngine;

    try {
      if (tier === 'pro' || tier === 'lite_pro') {
        const ai = deps.getGeminiClient();
        const list = await ai.models.list();
        const models: string[] = [];
        for await (const m of list) {
          if (m.name) {
            const cleanId = m.name.replace(/^models\//, '');
            models.push(cleanId);
          }
        }
        res.json({ models });
        return;
      }

      if (tier === 'spitze') {
        const apiKey = process.env.GROQ_TRANSLATE_API_KEY?.trim();
        if (!apiKey) throw new Error('GROQ_TRANSLATE_API_KEY is not configured.');
        const r = await fetch('https://api.groq.com/openai/v1/models', {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        if (!r.ok) throw new Error(`Provider returned HTTP ${r.status}`);
        const data = (await r.json()) as { data?: Array<{ id?: string }> };
        const models = (data.data || [])
          .map((m) => m.id || '')
          .filter((id) => id && !/(?:whisper|orpheus|prompt-guard|safeguard|tts|stt|\bguard\b)/i.test(id));
        res.json({ models });
        return;
      }

      if (tier === 'bunny') {
        const apiKey = process.env.A2AGENT_API_KEY?.trim();
        if (!apiKey) throw new Error('A2AGENT_API_KEY is not configured.');
        const r = await fetch('https://api.a2agent.me/v1/models', {
          headers: { Authorization: `Bearer ${apiKey}`, 'User-Agent': 'aistudio-build' },
        });
        if (!r.ok) throw new Error(`Provider returned HTTP ${r.status}`);
        const data = (await r.json()) as { data?: Array<{ id?: string }> };
        const models = (data.data || [])
          .map((m) => m.id || '')
          .filter((id) => id && !/(?:whisper|tts|stt|embed|image|vision-only|audio)/i.test(id));
        res.json({ models });
        return;
      }

      if (tier === 'poop' || tier === 'nova') {
        const { apiKey, endpointUrl } =
          tier === 'nova' ? deps.getNovaCredentials() : deps.getKiraCredentials();
        const modelsUrl = endpointUrl.replace(/\/chat\/completions|\/completions/g, '/models');
        const r = await fetch(modelsUrl, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'User-Agent': 'aistudio-build',
          },
        });
        if (!r.ok) {
          throw new Error(
            `${tier === 'nova' ? 'Nova' : 'Kira'} endpoint returned HTTP ${r.status}`
          );
        }
        const raw = (await r.json()) as
          | { data?: Array<{ id?: string } | string>; models?: Array<{ id?: string; name?: string } | string> }
          | Array<{ id?: string } | string>;
        const listRaw = Array.isArray(raw)
          ? raw
          : Array.isArray(raw?.data)
            ? raw.data
            : Array.isArray(raw?.models)
              ? raw.models
              : [];
        const models = Array.from(
          new Set(
            listRaw
              .map((m) => {
                if (typeof m === 'string') return m.trim();
                if (m && typeof m === 'object') {
                  const obj = m as { id?: unknown; name?: unknown };
                  if (typeof obj.id === 'string') return obj.id.trim();
                  if (typeof obj.name === 'string') return obj.name.trim();
                }
                return '';
              })
              .filter(Boolean)
          )
        );
        res.json({
          models,
          note:
            tier === 'nova'
              ? 'This list shows models reported by the Nova (SubQ AI) key. Use Test to confirm access.'
              : 'This list shows all Kira models; your key may only allow some of them. Use Test to confirm.',
        });
        return;
      }

      res.status(400).json({ error: 'This engine has no dynamic models list.' });
    } catch (err) {
      res.status(502).json({ error: `Unable to load models: ${err instanceof Error ? err.message : String(err)}` });
    }
  });

  // POST /engines/:tier/test
  router.post('/:tier/test', async (req, res) => {
    const tier = req.params.tier as ConfigurableEngine;
    if (tier === 'lite_max' as unknown) {
      res.status(400).json({ error: 'Lite Max (DeepL) does not support prompt/model testing.' });
      return;
    }

    const adminKey = 'admin_session';
    try {
      checkAdminTestRateLimit(adminKey);
    } catch (rateErr) {
      res.status(429).json({ error: (rateErr as Error).message });
      return;
    }

    const body = (req.body || {}) as {
      draft?: Partial<EngineConfig>;
      sourceLanguage?: string;
      targetLanguage?: SupportedLanguage;
      text?: string;
      glossary?: string;
    };

    const text = (body.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Test sample text is required.' });
      return;
    }
    if (text.length > 2000) {
      res.status(400).json({ error: 'Test sample text cannot exceed 2,000 characters.' });
      return;
    }

    const paragraphs = text
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean)
      .slice(0, 3);

    if (paragraphs.length === 0) {
      res.status(400).json({ error: 'At least one paragraph is required.' });
      return;
    }

    const sourceLanguage = body.sourceLanguage || 'English';
    const targetLanguage = body.targetLanguage && SUPPORTED_LANGUAGES.includes(body.targetLanguage)
      ? body.targetLanguage
      : 'Urdu';

    activeTestAdmins.add(adminKey);
    const startMs = Date.now();

    try {
      if (tier === 'poop' || tier === 'nova') {
        const draft = body.draft || {};
        const systemPromptPreview = buildEngineSystemPrompt(tier, {
          sourceLanguage,
          targetLanguage,
          glossaryText: body.glossary || '',
          customPromptOverride: draft.translationPrompt,
        });

        const testItems = paragraphs.map((p, idx) => ({ id: `p${idx + 1}`, text: p }));
        const userPrompt = deps.buildKiraUserPrompt({
          targetLanguage,
          continuity: [],
          items: testItems,
        });

        const raw =
          tier === 'nova'
            ? await deps.callNovaStreamingOnce({
                systemPrompt: systemPromptPreview,
                userPrompt,
                controller: { paused: false, cancelled: false },
                draftOverride: draft,
              })
            : await deps.callKiraStreamingOnce({
                systemPrompt: systemPromptPreview,
                userPrompt,
                controller: { paused: false, cancelled: false },
                draftOverride: draft,
              });

        const check = deps.validateAndParseKiraBatch(
          raw,
          testItems.map((it) => ({ id: it.id, sourceText: it.text })),
          targetLanguage,
          sourceLanguage
        );

        const latencyMs = Date.now() - startMs;
        const outputs = testItems.map((it) => check.translations.get(it.id) || '');
        const validationErrors: string[] = [];
        if (!check.ok) {
          validationErrors.push(check.reason || 'Validation failed');
        }
        for (const [id, reason] of check.invalidReasons.entries()) {
          validationErrors.push(`${id}: ${reason}`);
        }

        res.json({
          ok: check.ok,
          model: draft.model || (tier === 'nova' ? deps.getNovaModelId() : deps.getKiraModelId()),
          latencyMs,
          outputs,
          validationErrors,
          systemPromptPreview: systemPromptPreview.slice(0, 15000),
          raw: raw.slice(0, 4000),
        });
        return;
      }

      // Pro, Lite Pro, Spitze, Bunny
      const draft = body.draft || {};
      const systemPromptPreview = buildEngineSystemPrompt(tier, {
        sourceLanguage,
        targetLanguage,
        glossaryText: body.glossary || '',
        customPromptOverride: draft.translationPrompt,
      });

      const taggedUserPrompt = paragraphs.map((p, i) => `[[${i + 1}]]${p}[[/${i + 1}]]`).join('\n\n');

      let raw = '';
      let effectiveModelUsed = draft.model || '';

      if (tier === 'pro' || tier === 'lite_pro') {
        effectiveModelUsed = draft.model || (tier === 'pro' ? 'gemini-4-hydrogen' : 'gemini-3.1-flash-lite');
        raw = await deps.callGemini({
          tier,
          systemInstruction: systemPromptPreview,
          prompt: taggedUserPrompt,
          controller: { paused: false, cancelled: false },
          draftOverride: draft,
        });
      } else if (tier === 'spitze') {
        effectiveModelUsed = draft.model || 'llama-3.3-70b-versatile';
        raw = await deps.callGroqTranslate({
          systemInstruction: systemPromptPreview,
          prompt: taggedUserPrompt,
          controller: { paused: false, cancelled: false },
          draftOverride: draft,
        });
      } else if (tier === 'bunny') {
        effectiveModelUsed = draft.model || 'deepseek-chat';
        raw = await deps.callA2AgentDeepSeek({
          systemInstruction: systemPromptPreview,
          prompt: taggedUserPrompt,
          controller: { paused: false, cancelled: false },
          draftOverride: draft,
        });
      }

      const latencyMs = Date.now() - startMs;
      const { outputs, errors } = parseBlocks(raw, paragraphs.length);

      res.json({
        ok: errors.length === 0 && outputs.length === paragraphs.length,
        model: effectiveModelUsed,
        latencyMs,
        outputs,
        validationErrors: errors,
        systemPromptPreview: systemPromptPreview.slice(0, 15000),
        raw: raw.slice(0, 4000),
      });
    } catch (testErr) {
      const msg = testErr instanceof Error ? testErr.message : String(testErr);
      res.json({
        ok: false,
        latencyMs: Date.now() - startMs,
        error: scrubSecretsFromString(msg, [
          process.env.GEMINI_API_KEY || '',
          process.env.GROQ_TRANSLATE_API_KEY || '',
          process.env.A2AGENT_API_KEY || '',
          ...getAllKiraApiKeys(),
          ...getAllNovaApiKeys(),
        ]),
        outputs: [],
        validationErrors: [msg],
      });
    } finally {
      activeTestAdmins.delete(adminKey);
    }
  });

  return router;
}

// --------------------------------------------------------------------------
// Custom Engines Router
// --------------------------------------------------------------------------

export function createCustomEnginesRouter(deps: {
  buildKiraUserPrompt: (p: { targetLanguage: SupportedLanguage; continuity: { source: string; translated: string }[]; items: { id: string; text: string }[] }) => string;
  validateAndParseKiraBatch: (raw: string, items: { id: string; sourceText: string }[], tgt: SupportedLanguage, src?: string) => { ok: boolean; translations: Map<string, string>; invalidReasons: Map<string, string>; reason: string };
}): express.Router {
  const router = express.Router();

  // GET /
  router.get('/', (_req, res) => {
    const list = listCustomEngines().map((eng) => {
      const keysMasked = eng.keys.map((k) => ({
        id: k.id,
        label: k.label,
        last4: k.last4,
        enabled: k.enabled,
        lastUsedAt: k.lastUsedAt,
        lastError: k.lastError,
        disabledUntil: k.disabledUntil,
      }));

      const stats = getCustomEngineStats(eng.id);

      // Count active/paused jobs
      const jobCounts = db
        .prepare(
          "SELECT COUNT(*) as count FROM translate_jobs WHERE engine_tier = ? AND status IN ('running', 'paused', 'parsed')"
        )
        .get(eng.id) as { count?: number } | undefined;

      // Count live unredeemed codes
      const codeCounts = db
        .prepare(
          "SELECT COUNT(*) as count FROM translate_access_codes WHERE tier = ? AND status = 'live' AND redeemed_at IS NULL"
        )
        .get(eng.id) as { count?: number } | undefined;

      return {
        ...eng,
        keys: keysMasked,
        stats,
        activeJobs: jobCounts?.count || 0,
        liveCodes: codeCounts?.count || 0,
      };
    });

    res.json({ engines: list });
  });

  // GET /presets
  router.get('/presets', (_req, res) => {
    res.json({ presets: ENGINE_PRESETS });
  });

  // POST /models — stateless model discovery using Base URL + API key (or stored engineId key)
  router.post('/models', async (req, res) => {
    const body = (req.body || {}) as {
      provider?: 'openai_compatible' | 'anthropic' | 'gemini';
      baseUrl?: string;
      apiKey?: string;
      engineId?: string;
      extraHeaders?: Record<string, string>;
    };

    try {
      const existing = body.engineId ? getCustomEngine(body.engineId) : null;
      const provider = body.provider || existing?.provider || 'openai_compatible';
      const baseUrl = (body.baseUrl || existing?.baseUrl || '').trim();
      if (!baseUrl) {
        res.status(400).json({ error: 'Base URL is required to load models.' });
        return;
      }

      let apiKey = (body.apiKey || '').trim();
      if (!apiKey && existing) {
        const storedKey = existing.keys.find((k) => k.enabled) || existing.keys[0];
        if (storedKey) {
          apiKey = decryptApiKey(storedKey.encrypted);
        }
      }
      if (!apiKey) {
        res.status(400).json({ error: 'Enter at least one API key first to load models.' });
        return;
      }

      const models = await discoverModelsForProvider({
        provider,
        baseUrl,
        apiKey,
        extraHeaders: body.extraHeaders || existing?.extraHeaders,
      });
      res.json({ models });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // POST /
  router.post('/', async (req, res) => {
    try {
      const created = await createCustomEngine(req.body || {}, 'admin');
      res.status(201).json({ ok: true, engine: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // PUT /:id
  router.put('/:id', async (req, res) => {
    const id = req.params.id;
    const body = (req.body || {}) as Partial<CustomEngine> & { force?: boolean };

    try {
      const current = getCustomEngine(id);
      if (!current) {
        res.status(404).json({ error: 'Custom translation engine not found.' });
        return;
      }

      // Quick access check if model or base URL changed and not force
      if ((body.model || body.baseUrl) && !body.force) {
        const candidateModel = (body.model !== undefined ? body.model : current.model).trim();
        const effectiveProvider = body.provider || current.provider;
        const candidateUrl = body.baseUrl
          ? await validateAndNormalizeEngineUrl(body.baseUrl, effectiveProvider)
          : current.baseUrl;
        const enabledKey = current.keys.find((k) => k.enabled);

        if (enabledKey && candidateModel && candidateModel !== 'default-model') {
          const plainKey = decryptApiKey(enabledKey.encrypted);
          const checkEngine: CustomEngine = {
            ...current,
            provider: effectiveProvider,
            model: candidateModel,
            baseUrl: candidateUrl,
          };
          try {
            await callCustomEngineOnce({
              engine: checkEngine,
              modelOverride: candidateModel,
              systemPrompt: 'Reply with OK',
              userPrompt: 'Reply with OK',
              keyOverride: plainKey,
            });
          } catch (checkErr) {
            const msg = checkErr instanceof Error ? checkErr.message : String(checkErr);
            res.status(400).json({
              error: `Model access check failed: ${msg.slice(0, 300)}`,
              modelAccessFailed: true,
            });
            return;
          }
        }
      }

      const updated = await updateCustomEngine(id, body, 'admin');
      clearEngineTransientCaches(id);
      clearCustomEngineKeyCooldowns(id);
      res.json({ ok: true, engine: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // POST /:id/keys
  router.post('/:id/keys', async (req, res) => {
    const id = req.params.id;
    const { label, value, force, model } = (req.body || {}) as {
      label?: string;
      value?: string;
      force?: boolean;
      model?: string;
    };
    if (!value?.trim()) {
      res.status(400).json({ error: 'API key value is required.' });
      return;
    }

    const current = getCustomEngine(id);
    if (!current) {
      res.status(404).json({ error: 'Custom engine not found.' });
      return;
    }

    const effectiveModel = (model ?? current.model ?? '').trim();
    if (!force && effectiveModel && effectiveModel !== 'default-model') {
      try {
        await callCustomEngineOnce({
          engine: { ...current, model: effectiveModel },
          modelOverride: effectiveModel,
          systemPrompt: 'Reply with OK',
          userPrompt: 'Reply with OK',
          keyOverride: value.trim(),
        });
      } catch (checkErr) {
        const msg = checkErr instanceof Error ? checkErr.message : String(checkErr);
        res.status(400).json({
          error: `Key verification failed: ${msg.slice(0, 300)}`,
          keyAccessFailed: true,
        });
        return;
      }
    }

    try {
      const updated = addCustomEngineKey(id, label || '', value.trim(), 'admin');
      clearEngineTransientCaches(id);
      res.status(201).json({ ok: true, engine: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // PATCH /:id/keys/:keyId
  router.patch('/:id/keys/:keyId', (req, res) => {
    const { id, keyId } = req.params;
    try {
      const updated = updateCustomEngineKey(id, keyId, req.body || {}, 'admin');
      res.json({ ok: true, engine: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // DELETE /:id/keys/:keyId
  router.delete('/:id/keys/:keyId', (req, res) => {
    const { id, keyId } = req.params;
    try {
      const updated = deleteCustomEngineKey(id, keyId, 'admin');
      res.json({ ok: true, engine: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // POST /:id/status
  router.post('/:id/status', (req, res) => {
    const id = req.params.id;
    const { status, force } = (req.body || {}) as { status?: 'draft' | 'live' | 'disabled'; force?: boolean };
    if (!status || !['draft', 'live', 'disabled'].includes(status)) {
      res.status(400).json({ error: 'Invalid status. Must be draft, live, or disabled.' });
      return;
    }
    try {
      const updated = setCustomEngineStatus(id, status, Boolean(force), 'admin');
      res.json({ ok: true, engine: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // POST /:id/test-connection
  router.post('/:id/test-connection', async (req, res) => {
    const id = req.params.id;
    const engine = getCustomEngine(id);
    if (!engine) {
      res.status(404).json({ error: 'Custom translation engine not found.' });
      return;
    }

    const body = (req.body || {}) as {
      modelOverride?: string;
      baseUrlOverride?: string;
      providerOverride?: 'openai_compatible' | 'anthropic' | 'gemini';
    };

    const effectiveProvider = body.providerOverride || engine.provider;
    let effectiveBaseUrl = engine.baseUrl;
    if (body.baseUrlOverride?.trim()) {
      try {
        effectiveBaseUrl = await validateAndNormalizeEngineUrl(body.baseUrlOverride, effectiveProvider);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Base URL.' });
        return;
      }
    }

    clearEngineTransientCaches(id);

    const results: Array<{ id: string; label: string; ok: boolean; error?: string; latencyMs: number }> = [];
    let models: string[] = [];

    // 1. Discover models first so even engines without a model selected yet can pick a valid model
    const enabledKeys = engine.keys.filter((k) => k.enabled);
    const discoveryKey = enabledKeys[0] || engine.keys[0];
    if (discoveryKey) {
      try {
        const plain = decryptApiKey(discoveryKey.encrypted);
        models = await discoverModelsForProvider({
          provider: effectiveProvider,
          baseUrl: effectiveBaseUrl,
          apiKey: plain,
          extraHeaders: engine.extraHeaders,
        });
      } catch {
        // model list discovery is optional; key completion tests still run if model is provided
      }
    }

    const candidateModel =
      (body.modelOverride || '').trim() ||
      (engine.model && engine.model !== 'default-model' ? engine.model.trim() : '') ||
      models[0] ||
      '';

    if (!candidateModel) {
      for (const key of enabledKeys) {
        results.push({
          id: key.id,
          label: key.label,
          ok: models.length > 0,
          error:
            models.length > 0
              ? undefined
              : 'Enter or select a Model ID to verify chat completion.',
          latencyMs: 0,
        });
      }
      res.json({ keys: results, models, suggestedModel: models[0] || '' });
      return;
    }

    const testEngine: CustomEngine = {
      ...engine,
      provider: effectiveProvider,
      baseUrl: effectiveBaseUrl,
      model: candidateModel,
    };

    // 2. Test enabled keys against the real candidateModel
    for (const key of enabledKeys) {
      const start = Date.now();
      try {
        const plain = decryptApiKey(key.encrypted);
        await callCustomEngineOnce({
          engine: testEngine,
          modelOverride: candidateModel,
          systemPrompt: 'Reply with OK',
          userPrompt: 'Reply with OK',
          keyOverride: plain,
        });
        clearCustomEngineKeyCooldowns(id, key.id);
        results.push({
          id: key.id,
          label: key.label,
          ok: true,
          latencyMs: Date.now() - start,
        });
      } catch (err) {
        results.push({
          id: key.id,
          label: key.label,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - start,
        });
      }
    }

    res.json({ keys: results, models, suggestedModel: models[0] || '' });
  });

  // POST /:id/test
  router.post('/:id/test', async (req, res) => {
    const id = req.params.id;
    const engine = getCustomEngine(id);
    if (!engine) {
      res.status(404).json({ error: 'Custom translation engine not found.' });
      return;
    }

    const adminKey = 'admin_session';
    try {
      checkAdminTestRateLimit(adminKey);
    } catch (rateErr) {
      res.status(429).json({ error: (rateErr as Error).message });
      return;
    }

    const body = (req.body || {}) as {
      draft?: Partial<CustomEngine>;
      sourceLanguage?: string;
      targetLanguage?: SupportedLanguage;
      text?: string;
      glossary?: string;
    };

    const text = (body.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'Test sample text is required.' });
      return;
    }

    const paragraphs = text
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean)
      .slice(0, 3);

    const sourceLanguage = body.sourceLanguage || 'English';
    const targetLanguage = body.targetLanguage && SUPPORTED_LANGUAGES.includes(body.targetLanguage)
      ? body.targetLanguage
      : 'Urdu';

    activeTestAdmins.add(adminKey);
    const startMs = Date.now();

    try {
      const draft = body.draft || {};
      const draftEngine: CustomEngine = {
        ...engine,
        ...draft,
        keys: engine.keys,
      };

      const systemPromptPreview = buildEngineSystemPrompt(engine.id, {
        sourceLanguage,
        targetLanguage,
        glossaryText: body.glossary || '',
        customPromptOverride: draft.translationPrompt || engine.translationPrompt,
      });

      const testItems = paragraphs.map((p, idx) => ({ id: `p${idx + 1}`, text: p }));
      const userPrompt = deps.buildKiraUserPrompt({
        targetLanguage,
        continuity: [],
        items: testItems,
      });

      const result = await callCustomEngineOnce({
        engine: draftEngine,
        modelOverride: draft.model,
        systemPrompt: systemPromptPreview,
        userPrompt,
      });

      const check = deps.validateAndParseKiraBatch(
        result.content,
        testItems.map((it) => ({ id: it.id, sourceText: it.text })),
        targetLanguage,
        sourceLanguage
      );

      const latencyMs = Date.now() - startMs;
      const outputs = testItems.map((it) => check.translations.get(it.id) || '');
      const validationErrors: string[] = [];
      if (!check.ok) {
        validationErrors.push(check.reason || 'Validation failed');
      }
      for (const [itemId, reason] of check.invalidReasons.entries()) {
        validationErrors.push(`${itemId}: ${reason}`);
      }

      try {
        await updateCustomEngine(id, { lastTestAt: new Date().toISOString(), lastTestOk: check.ok }, 'admin');
      } catch {
        // non-blocking test metadata update
      }

      res.json({
        ok: check.ok,
        model: result.modelUsed || draftEngine.model,
        latencyMs,
        outputs,
        validationErrors,
        systemPromptPreview: systemPromptPreview.slice(0, 15000),
        raw: result.content.slice(0, 4000),
      });
    } catch (testErr) {
      const msg = testErr instanceof Error ? testErr.message : String(testErr);
      try {
        await updateCustomEngine(id, { lastTestAt: new Date().toISOString(), lastTestOk: false }, 'admin');
      } catch {
        // non-blocking test metadata update
      }
      res.json({
        ok: false,
        latencyMs: Date.now() - startMs,
        error: msg,
        outputs: [],
        validationErrors: [msg],
      });
    } finally {
      activeTestAdmins.delete(adminKey);
    }
  });

  // GET /:id/history
  router.get('/:id/history', (req, res) => {
    const raw = getCustomEngineHistory(req.params.id);
    const history = raw.map((h) => ({
      savedAt: h.updatedAt || h.createdAt || new Date().toISOString(),
      savedBy: h.updatedBy || 'admin',
      config: h,
    }));
    res.json({ history });
  });

  // POST /:id/restore
  router.post('/:id/restore', (req, res) => {
    const { id } = req.params;
    const { index } = (req.body || {}) as { index?: number };
    if (typeof index !== 'number') {
      res.status(400).json({ error: 'History index is required.' });
      return;
    }
    try {
      const updated = restoreCustomEngineVersion(id, index, 'admin');
      res.json({ ok: true, engine: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // POST /:id/duplicate
  router.post('/:id/duplicate', (req, res) => {
    try {
      const cloned = duplicateCustomEngine(req.params.id, 'admin');
      res.status(201).json({ ok: true, engine: cloned });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // DELETE /:id
  router.delete('/:id', (req, res) => {
    try {
      deleteCustomEngine(req.params.id, 'admin');
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isConflict = msg.includes('Cannot delete');
      res.status(isConflict ? 409 : 400).json({ error: msg });
    }
  });

  // POST /:id/stats/reset
  router.post('/:id/stats/reset', (req, res) => {
    resetCustomEngineStats(req.params.id);
    res.json({ ok: true });
  });

  return router;
}
