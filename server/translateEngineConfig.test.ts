import assert from 'node:assert';
import {
  buildEngineSystemPrompt,
  getHonorificInstructions,
} from './translateEngineConfig.ts';
import { type SupportedLanguage } from './epub.ts';

// Current today's prompt builders for baseline comparison:
function originalTranslateBatchSystemInstruction(
  sourceLanguage: string,
  targetLanguage: SupportedLanguage
): string {
  return [
    `You are an award-winning literary translator translating from ${sourceLanguage} into ${targetLanguage}.`,
    getHonorificInstructions(targetLanguage),
    'FORMATTING RULES:',
    '- Each input paragraph is wrapped as [[N]]...[[/N]].',
    '- Output EVERY paragraph strictly in the same format [[N]]translated text[[/N]], preserving the exact index numbers.',
    '- Preserve subtle inline emphasis tags (<em>, <strong>, <i>, <b>) naturally where present in the source. Do NOT add markdown, headings, notes, or explanations outside [[N]]...[[/N]] blocks.',
    '- Keep character names, honorifics, and terms strictly consistent with the Book Context & Glossary.',
  ].join('\n\n');
}

function originalKiraSystemPromptWithGermanFix(
  sourceLanguage: string,
  targetLanguage: SupportedLanguage,
  glossaryText: string
): string {
  const srcLabel = sourceLanguage && sourceLanguage !== 'auto' ? sourceLanguage : 'the source language';
  return [
    `You are an expert literary translator translating from ${srcLabel} into ${targetLanguage}.`,
    `Write like a professional published translation: natural, fluent, emotionally faithful, as if the`,
    `text had been written in ${targetLanguage}. Never translate word for word.`,
    '',
    'RULES',
    `1. Translate 100% of every input paragraph into natural ${targetLanguage}. NEVER skip a paragraph, NEVER leave sentences untranslated in ${srcLabel}, and NEVER refuse, truncate, summarize, or omit content.`,
    '2. Translate meaning, not words. Idioms and phrasal verbs by meaning:',
    '   "I could tell" = I noticed/sensed (not "I was able to tell");',
    '   "change one\'s mind" = change one\'s decision; "after all" = anyway / as expected (not "at the end");',
    '   "the other day" = a few days ago (not "the second day"); "by any chance" = perhaps / is it that;',
    '   "call out / call someone over" = shout to / summon (a phone call only if a phone is involved);',
    '   "Hey!" is an interjection, never transliterate it. Watch homographs (maze/desk, tear/tear).',
    '3. Names and honorifics stay intact: -san, -kun, -chan, -senpai, -sensei, -sama are kept',
    `   and written in the ${targetLanguage} script. Never alter character names; follow the glossary spelling.`,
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
    `   ${targetLanguage}: idiomatic, smooth prose.`,
    '8. Output ONLY the requested JSON object: {"t":[{"id":"...","text":"..."}]}.',
    '',
    `GLOSSARY (source → ${targetLanguage}; (f)=female, (m)=male):`,
    glossaryText || 'none',
  ].join('\n');
}

const targetLanguages: SupportedLanguage[] = ['Urdu', 'Hindi', 'German', 'Japanese'];
const nonPoopEngines = ['pro', 'lite_pro', 'spitze', 'bunny'] as const;

console.log('Running translateEngineConfig prompt byte-identical tests...');

// 1. Test non-Poop engines (Gemini, Spitze, Bunny)
for (const engine of nonPoopEngines) {
  for (const target of targetLanguages) {
    const generated = buildEngineSystemPrompt(engine, {
      sourceLanguage: 'Japanese',
      targetLanguage: target,
    });
    const baseline = originalTranslateBatchSystemInstruction('Japanese', target);
    assert.strictEqual(
      generated,
      baseline,
      `Byte-mismatch for engine=${engine}, target=${target}!`
    );
  }
}

// 2. Test Poop engine
for (const target of targetLanguages) {
  const sampleGlossary = 'Rin (f) → رن\nHaruki (m) → ہاروکی';
  const generatedWithGlossary = buildEngineSystemPrompt('poop', {
    sourceLanguage: 'Japanese',
    targetLanguage: target,
    glossaryText: sampleGlossary,
  });
  const baselineWithGlossary = originalKiraSystemPromptWithGermanFix('Japanese', target, sampleGlossary);
  assert.strictEqual(
    generatedWithGlossary,
    baselineWithGlossary,
    `Byte-mismatch for engine=poop with glossary, target=${target}!`
  );

  const generatedEmptyGlossary = buildEngineSystemPrompt('poop', {
    sourceLanguage: 'auto',
    targetLanguage: target,
  });
  const baselineEmptyGlossary = originalKiraSystemPromptWithGermanFix('auto', target, '');
  assert.strictEqual(
    generatedEmptyGlossary,
    baselineEmptyGlossary,
    `Byte-mismatch for engine=poop with empty glossary, target=${target}!`
  );
}

console.log('All byte-identical prompt assertions passed successfully!');
