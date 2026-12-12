import { db } from './db.ts';
import { pgDb } from '../src/db/index.ts';
import { platformSettings } from '../src/db/schema.ts';
import { persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { type SupportedLanguage } from './epub.ts';

export type ConfigurableEngine = 'pro' | 'lite_pro' | 'spitze' | 'bunny' | 'poop' | 'nova';

export interface EngineConfig {
  model: string;                 // '' = built-in default / automatic
  fallbackModels: string[];      // spitze & bunny only; [] = built-in priority list
  allowAutoDiscovery: boolean;   // spitze & bunny: also try other models found via /models (default true)
  temperature: number | null;    // null = built-in default (never sent for Gemini)
  reasoningEffort: 'low' | 'medium' | 'high' | null; // poop & nova; null = env or 'medium'
  concurrency: number | null;    // poop & nova, 1..8; null = env or 8
  translationPrompt: string;     // '' = built-in default prompt
  glossaryPrompt: string;        // '' = built-in default Pass-1 prompt
  updatedAt: string | null;
  updatedBy: string | null;      // admin email / id
}

export interface EngineHistoryItem {
  config: EngineConfig;
  savedAt: string;
  savedBy: string | null;
  model: string;
  promptSnippet: string;
  note?: string;
}

const CONFIG_PREFIX = 'translate_engine_cfg_';
const HISTORY_SUFFIX = '_history';
const MAX_HISTORY_ITEMS = 10;
const CLOUD_REFRESH_TTL_MS = 30_000;
let lastCloudRefreshAt = 0;

// In-memory cache for fast lookups
const configCache = new Map<string, EngineConfig>();

export function getHonorificInstructions(targetLanguage: SupportedLanguage): string {
  switch (targetLanguage) {
    case 'Urdu':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Preserve light-novel/Japanese honorifics naturally attached to character names using clean Urdu transliteration with hyphen or space:',
        '  -san -> سان (e.g. رِن-سان)',
        '  -chan -> چان (e.g. میساکی-چان)',
        '  -kun -> کُن (e.g. ہارُوکی-کُن)',
        '  -sama -> ساما (e.g. شینونومے-ساما)',
        '  -senpai -> سینپائی (e.g. تاکاگی-سینپائی)',
        '  -kouhai -> کوہائی',
        '  sensei -> سینسے (e.g. کوروکاوا-سینسے)',
        '  -dono -> دونو',
        '- NEVER erase, skip, or overly Westernize honorifics like "-san", "-kun", "-chan", "-sama", "-senpai", "sensei", or "-dono".',
        'URDU LITERARY & RTL RULES:',
        '- Write fluent, natural, expressive literary Urdu (اردو ادب) with proper Urdu punctuation (۔ ، ؟ !).',
        '- Do NOT drop dialogue nuance, emotional tone, or speaker voice.',
      ].join('\n');
    case 'Hindi':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Preserve light-novel/Japanese honorifics naturally attached to character names in Devanagari Hindi:',
        '  -san -> सान, -chan -> चान, -kun -> कुन, -sama -> सामा, -senpai -> सेनपाई, -kouhai -> कोहाई, sensei -> सेनसेई, -dono -> दोनो (e.g., रिन-सान, हारुकी-कुन).',
        '- Write natural literary Hindi prose matching dialogue register.',
      ].join('\n');
    case 'Chinese':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        '- Write fluent Simplified Chinese (简体中文).',
        '- Preserve light-novel honorifics faithfully alongside names: -san -> 桑, -chan -> 酱, -kun -> 君, -sama -> 大人 / 萨玛, -senpai -> 前辈, -kouhai -> 后辈, sensei -> 老师, -dono -> 殿下.',
      ].join('\n');
    case 'German':
    case 'French':
    case 'English':
      return [
        'HONORIFICS PRESERVATION RULE (MANDATORY):',
        `- Keep Japanese/light-novel honorifics hyphenated directly on character names in ${targetLanguage}: -san, -chan, -kun, -sama, -senpai, -kouhai, -sensei, -dono (e.g., Rin-san, Haruki-kun, Takagi-senpai, Kurokawa-sensei).`,
        `- Write fluent, natural literary ${targetLanguage} prose without literal stiffness.`,
      ].join('\n');
    case 'Japanese':
    default:
      return 'Write fluent, natural literary Japanese preserving character voice, keigo levels, and established honorifics.';
  }
}

export function getDefaultConfig(tier: ConfigurableEngine): EngineConfig {
  return {
    model: '',
    fallbackModels: [],
    allowAutoDiscovery: true,
    temperature: null,
    reasoningEffort: null,
    concurrency: null,
    translationPrompt: '',
    glossaryPrompt: '',
    updatedAt: null,
    updatedBy: null,
  };
}

export function getDefaultTranslationPrompt(tier: ConfigurableEngine | string): string {
  if (tier === 'poop' || tier === 'nova' || tier.startsWith('custom_')) {
    return [
      'You are an expert literary translator translating from {{sourceLanguage}} into {{targetLanguage}}.',
      'Write like a professional published translation: natural, fluent, emotionally faithful, as if the',
      'text had been written in {{targetLanguage}}. Never translate word for word.',
      '',
      'RULES',
      '1. Translate 100% of every input paragraph into natural {{targetLanguage}}. NEVER skip a paragraph, NEVER leave sentences untranslated in {{sourceLanguage}}, and NEVER refuse, truncate, summarize, or omit content.',
      '2. Translate meaning, not words. Idioms and phrasal verbs by meaning:',
      '   "I could tell" = I noticed/sensed (not "I was able to tell");',
      '   "change one\'s mind" = change one\'s decision; "after all" = anyway / as expected (not "at the end");',
      '   "the other day" = a few days ago (not "the second day"); "by any chance" = perhaps / is it that;',
      '   "call out / call someone over" = shout to / summon (a phone call only if a phone is involved);',
      '   "Hey!" is an interjection, never transliterate it. Watch homographs (maze/desk, tear/tear).',
      '3. Names and honorifics stay intact: -san, -kun, -chan, -senpai, -sensei, -sama are kept',
      '   and written in the {{targetLanguage}} script. Never alter character names; follow the glossary spelling.',
      '4. Grammatical gender: for languages with gendered verbs or adjectives (Urdu, Hindi, French, German,',
      '   Spanish, Arabic, etc.), work out from the context who is speaking and who is addressed, and make',
      '   the grammar agree. Female characters must never get masculine forms, and vice versa.',
      '5. Register: teenage dialogue is casual and spoken, not formal or literary. Polite forms only where',
      '   the original is polite. Keep each character\'s speech style consistent: German du/Sie, French tu/vous, Urdu/Hindi tum/aap.',
      '6. Keep every number, name, URL, quote, and nuance faithfully. No translator notes or commentary.',
      '7. Language-specific style:',
      '   Urdu: natural fluent Urdu (اردو), proper Urdu punctuation and full stop "۔".',
      '   Hindi: everyday Devanagari Hindi, not overly Sanskritised.',
      '   German: „…“ quotation marks (the closing mark is “, never a plain "). French: « … » with correct spacing before ! ? : ;',
      '   {{targetLanguage}}: idiomatic, smooth prose.',
    ].join('\n');
  }

  // Gemini (pro, lite_pro) and Groq (spitze), DeepSeek (bunny) default
  return [
    'You are an award-winning literary translator translating from {{sourceLanguage}} into {{targetLanguage}}.',
    '{{honorifics}}',
  ].join('\n\n');
}

export function getDefaultGlossaryPrompt(tier: ConfigurableEngine | string): string {
  if (tier === 'poop' || tier === 'nova' || tier.startsWith('custom_')) {
    return 'You extract a consistent literary glossary and character list for translating into {{targetLanguage}}. Output ONLY valid JSON.';
  }

  return [
    'You are an elite literary translator and terminology architect translating "{{title}}" into {{targetLanguage}}.',
    '{{honorifics}}',
    'Return ONLY valid JSON matching the requested schema with no markdown fences.',
  ].join('\n\n');
}

export function getLockedFormatPreview(tier: ConfigurableEngine | string): string {
  if (tier === 'poop' || tier === 'nova' || tier.startsWith('custom_')) {
    return [
      '8. Output ONLY the requested JSON object: {"t":[{"id":"...","text":"..."}]}.',
      '',
      'GLOSSARY (source → {{targetLanguage}}; (f)=female, (m)=male):',
      '{{glossary}}',
    ].join('\n');
  }

  return [
    'FORMATTING RULES:',
    '- Each input paragraph is wrapped as [[N]]...[[/N]].',
    '- Output EVERY paragraph strictly in the same format [[N]]translated text[[/N]], preserving the exact index numbers.',
    '- Preserve subtle inline emphasis tags (<em>, <strong>, <i>, <b>) naturally where present in the source. Do NOT add markdown, headings, notes, or explanations outside [[N]]...[[/N]] blocks.',
    '- Keep character names, honorifics, and terms strictly consistent with the Book Context & Glossary.',
  ].join('\n\n');
}

export function fillPromptPlaceholders(
  template: string,
  vars: {
    sourceLanguage?: string;
    targetLanguage: SupportedLanguage;
    honorifics?: string;
    glossary?: string;
    title?: string;
    isPoopOrJson?: boolean;
  }
): string {
  let src = vars.sourceLanguage || 'English';
  if (vars.isPoopOrJson) {
    src = vars.sourceLanguage && vars.sourceLanguage !== 'auto' ? vars.sourceLanguage : 'the source language';
  }
  const tgt = vars.targetLanguage;
  const honorifics = vars.honorifics !== undefined ? vars.honorifics : getHonorificInstructions(tgt);
  const glossary = vars.glossary || 'none';
  const title = vars.title || '';

  return template
    .replaceAll('{{sourceLanguage}}', src)
    .replaceAll('{{targetLanguage}}', tgt)
    .replaceAll('{{honorifics}}', honorifics)
    .replaceAll('{{glossary}}', glossary)
    .replaceAll('{{title}}', title);
}

export function buildEngineSystemPrompt(
  tier: string,
  params: {
    sourceLanguage: string;
    targetLanguage: SupportedLanguage;
    glossaryText?: string;
    customPromptOverride?: string;
  }
): string {
  const isJson = tier === 'poop' || tier === 'nova' || tier.startsWith('custom_');

  if (isJson) {
    const rawTemplate =
      params.customPromptOverride !== undefined && params.customPromptOverride !== null
        ? params.customPromptOverride
        : ((tier === 'poop' || tier === 'nova') ? getEngineConfig(tier).translationPrompt : '') || getDefaultTranslationPrompt(tier);

    const filledPrompt = fillPromptPlaceholders(rawTemplate, {
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
      glossary: params.glossaryText,
      isPoopOrJson: true,
    });

    const hasGlossaryPlaceholder = rawTemplate.includes('{{glossary}}');

    const lockedRule8 = '8. Output ONLY the requested JSON object: {"t":[{"id":"...","text":"..."}]}.';
    const lockedGlossary = [
      '',
      `GLOSSARY (source → ${params.targetLanguage}; (f)=female, (m)=male):`,
      params.glossaryText || 'none',
    ].join('\n');

    if (hasGlossaryPlaceholder) {
      return `${filledPrompt}\n${lockedRule8}`;
    }

    return `${filledPrompt}\n${lockedRule8}\n${lockedGlossary}`;
  }

  // Gemini (pro, lite_pro) and Groq (spitze), DeepSeek (bunny)
  const cfg = (tier === 'pro' || tier === 'lite_pro' || tier === 'spitze' || tier === 'bunny')
    ? getEngineConfig(tier)
    : getDefaultConfig('pro');

  const rawTemplate =
    params.customPromptOverride !== undefined && params.customPromptOverride !== null
      ? params.customPromptOverride
      : cfg.translationPrompt || getDefaultTranslationPrompt(tier as ConfigurableEngine);

  const filledPrompt = fillPromptPlaceholders(rawTemplate, {
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage,
    glossary: params.glossaryText,
    isPoopOrJson: false,
  });

  const lockedFormatting = [
    'FORMATTING RULES:',
    '- Each input paragraph is wrapped as [[N]]...[[/N]].',
    '- Output EVERY paragraph strictly in the same format [[N]]translated text[[/N]], preserving the exact index numbers.',
    '- Preserve subtle inline emphasis tags (<em>, <strong>, <i>, <b>) naturally where present in the source. Do NOT add markdown, headings, notes, or explanations outside [[N]]...[[/N]] blocks.',
    '- Keep character names, honorifics, and terms strictly consistent with the Book Context & Glossary.',
  ].join('\n\n');

  return [filledPrompt, lockedFormatting].join('\n\n');
}

export function getEngineConfig(tier: ConfigurableEngine): EngineConfig {
  const cached = configCache.get(tier);
  if (cached) return cached;

  const defaults = getDefaultConfig(tier);
  try {
    const row = db
      .prepare('SELECT value FROM platform_settings WHERE key = ?')
      .get(`${CONFIG_PREFIX}${tier}`) as { value?: string } | undefined;

    if (!row?.value) {
      configCache.set(tier, defaults);
      return defaults;
    }

    const parsed = JSON.parse(row.value) as Partial<EngineConfig>;
    const merged: EngineConfig = {
      model: typeof parsed.model === 'string' ? parsed.model.trim() : defaults.model,
      fallbackModels: Array.isArray(parsed.fallbackModels)
        ? parsed.fallbackModels.map((m) => String(m).trim()).filter(Boolean)
        : defaults.fallbackModels,
      allowAutoDiscovery: parsed.allowAutoDiscovery !== false,
      temperature: typeof parsed.temperature === 'number' ? parsed.temperature : defaults.temperature,
      reasoningEffort:
        parsed.reasoningEffort === 'low' || parsed.reasoningEffort === 'medium' || parsed.reasoningEffort === 'high'
          ? parsed.reasoningEffort
          : defaults.reasoningEffort,
      concurrency: typeof parsed.concurrency === 'number' ? parsed.concurrency : defaults.concurrency,
      translationPrompt: typeof parsed.translationPrompt === 'string' ? parsed.translationPrompt : defaults.translationPrompt,
      glossaryPrompt: typeof parsed.glossaryPrompt === 'string' ? parsed.glossaryPrompt : defaults.glossaryPrompt,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : defaults.updatedAt,
      updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : defaults.updatedBy,
    };
    configCache.set(tier, merged);
    return merged;
  } catch {
    configCache.set(tier, defaults);
    return defaults;
  }
}

export function getEngineHistory(tier: ConfigurableEngine): EngineHistoryItem[] {
  try {
    const row = db
      .prepare('SELECT value FROM platform_settings WHERE key = ?')
      .get(`${CONFIG_PREFIX}${tier}${HISTORY_SUFFIX}`) as { value?: string } | undefined;
    if (!row?.value) return [];
    const list = JSON.parse(row.value);
    return Array.isArray(list) ? list.slice(0, MAX_HISTORY_ITEMS) : [];
  } catch {
    return [];
  }
}

const MODEL_NAME_RE = /^[A-Za-z0-9._:/@-]*$/;

export function validateEngineConfigPartial(tier: string, partial: Partial<EngineConfig>): void {
  if (tier === 'lite_max') {
    throw new Error('DeepL has no model or prompt settings.');
  }
  const validTiers = new Set<string>(['pro', 'lite_pro', 'spitze', 'bunny', 'poop', 'nova']);
  if (!validTiers.has(tier)) {
    throw new Error(`Unsupported configurable engine tier: ${tier}`);
  }

  if (partial.model !== undefined && partial.model !== null) {
    const trimmed = partial.model.trim();
    if (trimmed.length > 120) {
      throw new Error('Model name must be at most 120 characters.');
    }
    if (trimmed && !MODEL_NAME_RE.test(trimmed)) {
      throw new Error('Model name contains invalid characters. Allowed: letters, digits, and . _ : / @ -');
    }
  }

  if (partial.fallbackModels !== undefined && partial.fallbackModels !== null) {
    if (!Array.isArray(partial.fallbackModels)) {
      throw new Error('Fallback models must be an array of strings.');
    }
    if (partial.fallbackModels.length > 12) {
      throw new Error('Maximum 12 fallback models allowed.');
    }
    for (const m of partial.fallbackModels) {
      const trimmed = String(m).trim();
      if (trimmed.length > 120 || !MODEL_NAME_RE.test(trimmed)) {
        throw new Error(`Invalid fallback model name: "${m}"`);
      }
    }
  }

  if (partial.temperature !== undefined && partial.temperature !== null) {
    if (typeof partial.temperature !== 'number' || partial.temperature < 0 || partial.temperature > 1.5) {
      throw new Error('Temperature must be between 0 and 1.5.');
    }
  }

  if (partial.concurrency !== undefined && partial.concurrency !== null) {
    if (
      typeof partial.concurrency !== 'number' ||
      !Number.isInteger(partial.concurrency) ||
      partial.concurrency < 1 ||
      partial.concurrency > 8
    ) {
      throw new Error('Concurrency must be an integer between 1 and 8.');
    }
  }

  if (partial.reasoningEffort !== undefined && partial.reasoningEffort !== null) {
    if (!['low', 'medium', 'high'].includes(partial.reasoningEffort)) {
      throw new Error('Reasoning effort must be low, medium, or high.');
    }
  }

  if (partial.translationPrompt !== undefined && partial.translationPrompt !== null) {
    if (typeof partial.translationPrompt !== 'string' || partial.translationPrompt.length > 12000) {
      throw new Error('Translation prompt must be at most 12,000 characters.');
    }
  }

  if (partial.glossaryPrompt !== undefined && partial.glossaryPrompt !== null) {
    if (typeof partial.glossaryPrompt !== 'string' || partial.glossaryPrompt.length > 12000) {
      throw new Error('Glossary prompt must be at most 12,000 characters.');
    }
  }
}

export function saveEngineConfig(
  tier: ConfigurableEngine,
  partial: Partial<EngineConfig>,
  adminId: string | null = null,
  note = 'Admin update'
): EngineConfig {
  validateEngineConfigPartial(tier, partial);

  const current = getEngineConfig(tier);
  const nowIso = new Date().toISOString();

  // Create prompt snippet for history
  const promptForSnippet = partial.translationPrompt !== undefined ? partial.translationPrompt : current.translationPrompt;
  const historyItem: EngineHistoryItem = {
    config: { ...current },
    savedAt: nowIso,
    savedBy: adminId,
    model: current.model,
    promptSnippet: (promptForSnippet || '').slice(0, 80),
    note,
  };

  const updated: EngineConfig = {
    ...current,
    ...partial,
    model: partial.model !== undefined ? partial.model.trim() : current.model,
    fallbackModels: partial.fallbackModels !== undefined
      ? partial.fallbackModels.map((m) => m.trim()).filter(Boolean)
      : current.fallbackModels,
    allowAutoDiscovery: partial.allowAutoDiscovery !== undefined ? Boolean(partial.allowAutoDiscovery) : current.allowAutoDiscovery,
    temperature: partial.temperature !== undefined ? partial.temperature : current.temperature,
    reasoningEffort: partial.reasoningEffort !== undefined ? partial.reasoningEffort : current.reasoningEffort,
    concurrency: partial.concurrency !== undefined ? partial.concurrency : current.concurrency,
    translationPrompt: partial.translationPrompt !== undefined ? partial.translationPrompt : current.translationPrompt,
    glossaryPrompt: partial.glossaryPrompt !== undefined ? partial.glossaryPrompt : current.glossaryPrompt,
    updatedAt: nowIso,
    updatedBy: adminId,
  };

  const history = getEngineHistory(tier);
  const newHistory = [historyItem, ...history].slice(0, MAX_HISTORY_ITEMS);

  const cfgKey = `${CONFIG_PREFIX}${tier}`;
  const historyKey = `${CONFIG_PREFIX}${tier}${HISTORY_SUFFIX}`;

  const stmt = db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  );

  db.exec('BEGIN');
  try {
    stmt.run(cfgKey, JSON.stringify(updated), nowIso);
    stmt.run(historyKey, JSON.stringify(newHistory), nowIso);
    db.exec('COMMIT');
  } catch (txErr) {
    db.exec('ROLLBACK');
    throw txErr;
  }

  configCache.set(tier, updated);

  persistPlatformSettingKeyToCloudBg(cfgKey);
  persistPlatformSettingKeyToCloudBg(historyKey);

  return updated;
}

export function resetEngineConfig(tier: ConfigurableEngine, adminId: string | null = null): EngineConfig {
  const defaults = getDefaultConfig(tier);
  return saveEngineConfig(tier, defaults, adminId, 'Reset to defaults');
}

export function restoreEngineVersion(
  tier: ConfigurableEngine,
  index: number,
  adminId: string | null = null
): EngineConfig {
  const history = getEngineHistory(tier);
  if (index < 0 || index >= history.length) {
    throw new Error('Invalid history version index.');
  }
  const target = history[index];
  return saveEngineConfig(tier, target.config, adminId, `Restored from version ${index + 1} (${target.savedAt})`);
}

export async function refreshEngineConfigFromCloud(): Promise<void> {
  const now = Date.now();
  if (now - lastCloudRefreshAt < CLOUD_REFRESH_TTL_MS) {
    return;
  }
  lastCloudRefreshAt = now;

  if (!pgDb) return;

  try {
    const cloudRows = await pgDb
      .select({
        key: platformSettings.key,
        value: platformSettings.value,
        updatedAt: platformSettings.updatedAt,
      })
      .from(platformSettings);

    const relevant = cloudRows.filter(
      (r) =>
        r.key.startsWith(CONFIG_PREFIX) ||
        r.key.startsWith('translate_custom_engine_') ||
        r.key === 'translate_custom_engines_index'
    );

    if (relevant.length > 0) {
      const stmt = db.prepare(
        'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      );
      db.exec('BEGIN');
      try {
        for (const r of relevant) {
          stmt.run(r.key, r.value, r.updatedAt);
        }
        db.exec('COMMIT');
      } catch (txErr) {
        db.exec('ROLLBACK');
        throw txErr;
      }
    }

    configCache.clear();
  } catch (err) {
    console.warn('[translateEngineConfig] Cloud SQL refresh failed:', err);
  }
}
