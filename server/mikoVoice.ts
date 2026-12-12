import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { verifySessionToken, type SessionPayload } from './auth.ts';
import { persistMikoVoiceUsageToCloudBg, persistPlatformSettingKeyToCloudBg } from './cloudSync.ts';
import { getUserTimeOfDayLabel, insertCompanionCallLogMessage } from './companion.ts';
import { getPlatformConfig } from './config.ts';
import { db } from './db.ts';
import { recallUserMemory, rememberFromTurn } from './gbrain.ts';
import {
  MAX_OPEN_WS_CONNECTIONS,
  decrementOpenWsCount,
  extractWsClientIp,
  getOpenWsCount,
  hasRecentStrikes,
  incrementOpenWsCount,
  isBanned,
  isUnderAttack,
  recordSecurityBlock,
  strike,
  wsUpgradeLimiter,
} from './security.ts';

const DEEPGRAM_AGENT_URL = 'wss://agent.deepgram.com/v1/agent/converse';
const MAX_CONCURRENT_CALLS = 40;
const KEEPALIVE_INTERVAL_MS = 8000;
const TICK_INTERVAL_MS = 1000;

const MIKO_VOICES: Record<string, ['v1' | 'v2', string]> = {
  bg: ['v2', 'flux-gergana-bg'],
  bn: ['v2', 'flux-sumaiya-bn'],
  ca: ['v2', 'flux-judit-ca'],
  da: ['v2', 'flux-pernille-da'],
  de: ['v1', 'aura-2-lara-de'],
  en: ['v2', 'flux-ayumi-ja'], // owner's choice: Japanese voice speaking English (cute accent)
  es: ['v1', 'aura-2-celeste-es'],
  et: ['v2', 'flux-triin-et'],
  fi: ['v2', 'flux-kirsi-fi'],
  fr: ['v1', 'aura-2-agathe-fr'],
  gu: ['v2', 'flux-hetal-gu'],
  hr: ['v2', 'flux-mihaela-hr'],
  hu: ['v2', 'flux-kinga-hu'],
  id: ['v2', 'flux-dewi-id'],
  it: ['v1', 'aura-2-maia-it'],
  ja: ['v2', 'flux-ayumi-ja'],
  // Urdu / Hindi / Punjabi also use the Japanese voice (owner's choice: cute Japanese accent)
  ur: ['v2', 'flux-ayumi-ja'],
  hi: ['v2', 'flux-ayumi-ja'],
  pa: ['v2', 'flux-ayumi-ja'],
  ko: ['v2', 'flux-soojin-ko'],
  lt: ['v2', 'flux-goda-lt'],
  lv: ['v2', 'flux-agnese-lv'],
  mr: ['v2', 'flux-sneha-mr'],
  ms: ['v2', 'flux-izzah-ms'],
  nl: ['v1', 'aura-2-beatrix-nl'],
  no: ['v2', 'flux-ida-no'],
  pl: ['v2', 'flux-zuzanna-pl'],
  pt: ['v2', 'flux-benedita-pt'],
  ro: ['v2', 'flux-ioana-ro'],
  ru: ['v2', 'flux-polina-ru'],
  sk: ['v2', 'flux-dominika-sk'],
  sl: ['v2', 'flux-katja-sl'],
  sv: ['v2', 'flux-charlotta-sv'],
  ta: ['v2', 'flux-kavya-ta'],
  te: ['v2', 'flux-sravani-te'],
  tl: ['v2', 'flux-liezel-tl'],
  tr: ['v2', 'flux-zeynep-tr'],
  uk: ['v2', 'flux-solomiya-uk'],
  vi: ['v2', 'flux-hoa-vi'],
  zh: ['v2', 'flux-chiaying-zh'],
};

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

// Languages with no voice on calls (Sindhi, Pashto, Saraiki): Miko answers them in easy English.
const MIKO_NO_VOICE_ENGLISH = new Set(['sd', 'ps', 'skr']);

// Languages Deepgram Flux speech-to-text understands (ur/pa sound like hi to Flux, which is fine:
// Urdu and Hindi are the same spoken language, and the reply script follows the user's region).
const MIKO_FLUX_STT_LANGS = new Set(['en', 'es', 'fr', 'de', 'hi', 'ur', 'pa', 'ru', 'pt', 'ja', 'it', 'nl']);
const MIKO_NOVA_LISTEN = JSON.stringify({
  type: 'UpdateListen',
  listen: { provider: { type: 'deepgram', version: 'v1', model: 'nova-3', language: 'multi', keyterms: ['Miko'] } },
});

const IGNORED_DEEPGRAM_TYPES = new Set([
  'History',
  'LatencyReport',
  'Welcome',
  'Warning',
  'PromptUpdated',
  'SpeakUpdated',
  'FunctionCallResponse',
  'EndOfTurn',
  'ListenUpdated',
  'FunctionCallCancelled',
]);

type ActiveCallEntry = {
  userId: string;
  clientWs: WebSocket;
  dgWs: WebSocket | null;
  startedAt: number;
};

const activeCallsByUser = new Map<string, ActiveCallEntry>();

function getDeepgramApiKey(): string {
  return (process.env.DEEPGRAM_API_KEY || '').trim();
}

const USER_QUOTA_KEY_PREFIX = 'miko_voice_user_quota_';

export function getUserMikoDailyQuotaOverride(userId: string): number | null {
  const key = `${USER_QUOTA_KEY_PREFIX}${userId}`;
  const row = db
    .prepare('SELECT value FROM platform_settings WHERE key = ?')
    .get(key) as { value: string } | undefined;
  if (!row || row.value.trim() === '') return null;
  const n = Number(row.value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(600, Math.floor(n)));
}

export function setUserMikoDailyQuotaOverride(userId: string, minutes: number | null): number | null {
  const key = `${USER_QUOTA_KEY_PREFIX}${userId}`;
  const now = new Date().toISOString();
  const normalized =
    minutes === null ? null : Math.max(0, Math.min(600, Math.floor(minutes)));
  const val = normalized === null ? '' : String(normalized);
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, val, now);
  persistPlatformSettingKeyToCloudBg(key);
  return normalized;
}

export function getAllUserMikoQuotaOverrides(): Map<string, number> {
  const rows = db
    .prepare("SELECT key, value FROM platform_settings WHERE key LIKE 'miko_voice_user_quota_%'")
    .all() as { key: string; value: string }[];
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!r.value || r.value.trim() === '') continue;
    const n = Number(r.value);
    if (!Number.isFinite(n)) continue;
    const userId = r.key.slice(USER_QUOTA_KEY_PREFIX.length);
    if (userId) {
      out.set(userId, Math.max(0, Math.min(600, Math.floor(n))));
    }
  }
  return out;
}

function resolveEffectiveUserQuota(userId: string, cfg: ReturnType<typeof getPlatformConfig>) {
  const override = getUserMikoDailyQuotaOverride(userId);
  const dailyMinutes = override !== null ? override : cfg.mikoVoiceDailyMinutes;
  const maxCallMinutes =
    override !== null
      ? override === 0
        ? Math.max(cfg.mikoVoiceMaxCallMinutes, 60)
        : Math.max(cfg.mikoVoiceMaxCallMinutes, Math.min(60, override))
      : cfg.mikoVoiceMaxCallMinutes;
  return { dailyMinutes, maxCallMinutes, customQuotaMinutes: override };
}

export function getKarachiDayString(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value || '1970';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

export function getUserUsedSecondsToday(userId: string, day = getKarachiDayString()): number {
  const row = db
    .prepare('SELECT seconds FROM miko_voice_usage WHERE user_id = ? AND day = ?')
    .get(userId, day) as { seconds: number } | undefined;
  return Math.max(0, Number(row?.seconds || 0));
}

export function getMikoVoiceUserStatus(userId: string) {
  const cfg = getPlatformConfig();
  const configured = Boolean(getDeepgramApiKey());
  const usedSeconds = getUserUsedSecondsToday(userId);
  const { dailyMinutes, maxCallMinutes } = resolveEffectiveUserQuota(userId, cfg);
  const remainingSeconds =
    dailyMinutes === 0
      ? maxCallMinutes * 60
      : Math.max(0, dailyMinutes * 60 - usedSeconds);

  return {
    enabled: cfg.mikoVoiceEnabled,
    configured,
    dailyMinutes,
    usedSeconds,
    remainingSeconds,
    maxCallMinutes,
    pitchEn: cfg.mikoVoicePitchEn,
    pitchOther: cfg.mikoVoicePitchOther,
  };
}

export function getMikoVoiceAdminStats() {
  const today = getKarachiDayString();
  const row = db
    .prepare('SELECT COALESCE(SUM(seconds), 0) AS total_seconds FROM miko_voice_usage WHERE day = ?')
    .get(today) as { total_seconds: number } | undefined;
  const totalSecondsToday = Math.max(0, Number(row?.total_seconds || 0));
  return {
    configured: Boolean(getDeepgramApiKey()),
    activeCallsCount: activeCallsByUser.size,
    minutesUsedTodayAllUsers: Math.round((totalSecondsToday / 60) * 10) / 10,
  };
}

function sendJson(ws: WebSocket | null, payload: unknown): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // ignore socket write race during teardown
  }
}

function sendEndedAndClose(ws: WebSocket, reason: string, code = 4003): void {
  sendJson(ws, { type: 'ended', reason });
  try {
    ws.close(code, reason);
  } catch {
    try {
      ws.terminate();
    } catch {
      // ignore
    }
  }
}

function normalizeLanguageArg(rawArgs: unknown): string {
  let langRaw = '';
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs) as { language?: unknown };
      if (typeof parsed?.language === 'string') langRaw = parsed.language;
    } catch {
      langRaw = rawArgs;
    }
  } else if (rawArgs && typeof rawArgs === 'object') {
    const obj = rawArgs as { language?: unknown };
    if (typeof obj.language === 'string') langRaw = obj.language;
  }
  const normalized = langRaw.trim().toLowerCase();
  if (!normalized) return 'en';
  if (normalized.startsWith('skr')) return 'skr';
  const base = normalized.split(/[-_\s]/)[0] || normalized;
  if (base === 'skr') return 'skr';
  return base.slice(0, 2) || 'en';
}

function formatCallLogDuration(totalSeconds: number): string {
  const secs = Math.max(1, Math.floor(totalSeconds));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins <= 0) return `${secs} s`;
  return `${mins} min ${rem} s`;
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

const userMikoSockets = new Map<string, Set<WebSocket>>();
const preVerifiedMikoMeta = new WeakMap<IncomingMessage, SessionPayload>();

function rejectMikoUpgrade(
  socket: import('node:stream').Duplex,
  statusLine: string,
  extraHeaders = ''
): void {
  try {
    socket.write(`HTTP/1.1 ${statusLine}\r\n${extraHeaders}Connection: close\r\n\r\n`);
  } catch {
    // ignore broken pipe
  }
  try {
    socket.destroy();
  } catch {
    // ignore
  }
}

export function attachMikoVoiceServer(server: HttpServer): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const rawUrl = req.url || '/';
      const ip = extractWsClientIp(req);
      const url = new URL(rawUrl, 'http://localhost');
      if (url.pathname !== '/ws/miko-call') return;

      if (rawUrl.length > 4096) {
        strike(ip, 2);
        recordSecurityBlock('malformed', ip);
        rejectMikoUpgrade(socket, '400 Bad Request');
        return;
      }

      const bannedSec = isBanned(ip);
      if (bannedSec > 0) {
        rejectMikoUpgrade(socket, '429 Too Many Requests', `Retry-After: ${bannedSec}\r\n`);
        return;
      }

      if (isUnderAttack() && hasRecentStrikes(ip)) {
        recordSecurityBlock('wsRejected', ip);
        rejectMikoUpgrade(socket, '429 Too Many Requests', 'Retry-After: 60\r\n');
        return;
      }

      const upgradeHit = wsUpgradeLimiter.take(`ip:${ip}`, isUnderAttack() ? 2 : 1);
      if (!upgradeHit.ok) {
        strike(ip, 1);
        recordSecurityBlock('wsRejected', ip);
        rejectMikoUpgrade(
          socket,
          '429 Too Many Requests',
          `Retry-After: ${upgradeHit.retryAfterSec}\r\n`
        );
        return;
      }

      const token = url.searchParams.get('token');
      const payload = token ? verifySessionToken(token) : null;
      if (!token || !payload) {
        strike(ip, 2);
        recordSecurityBlock('wsRejected', ip);
        rejectMikoUpgrade(socket, '401 Unauthorized');
        return;
      }

      if (getOpenWsCount() >= MAX_OPEN_WS_CONNECTIONS) {
        recordSecurityBlock('wsRejected', ip);
        rejectMikoUpgrade(socket, '503 Service Unavailable', 'Retry-After: 15\r\n');
        return;
      }

      preVerifiedMikoMeta.set(req, payload);
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (clientWs, req) => {
    incrementOpenWsCount();
    let countReleased = false;
    const releaseOpenCount = () => {
      if (!countReleased) {
        countReleased = true;
        decrementOpenWsCount();
      }
    };
    clientWs.once('close', releaseOpenCount);

    const url = new URL(req.url || '/ws/miko-call', 'http://localhost');
    const uiLang =
      String(url.searchParams.get('lang') || '')
        .toLowerCase()
        .match(/^[a-z]{2,3}/)?.[0] || '';
    // Urdu vs Hindi script: users in India (timezone Asia/Kolkata or device language hi) get Hindi
    // (Devanagari); everyone else gets Urdu script.
    const userTz = String(url.searchParams.get('tz') || '').slice(0, 64);
    const prefersHindiScript = /^Asia\/(Kolkata|Calcutta)$/.test(userTz) || uiLang === 'hi';

    let payload = preVerifiedMikoMeta.get(req) || null;
    if (!payload) {
      const token = url.searchParams.get('token');
      if (!token) {
        clientWs.close(4001, 'Authentication required');
        return;
      }
      payload = verifySessionToken(token);
      if (!payload) {
        clientWs.close(4001, 'Invalid session token');
        return;
      }
    }

    const device = db
      .prepare('SELECT id FROM user_devices WHERE id = ? AND user_id = ?')
      .get(payload.deviceId, payload.sub) as { id: string } | undefined;

    const profile = db
      .prepare('SELECT id, display_name, username, account_status FROM profiles WHERE id = ?')
      .get(payload.sub) as
      | { id: string; display_name: string; username: string; account_status: string }
      | undefined;

    if (!device || !profile || profile.account_status !== 'active') {
      clientWs.close(4003, 'Account unavailable');
      return;
    }

    const userId = profile.id;
    let mikoSet = userMikoSockets.get(userId);
    if (!mikoSet) {
      mikoSet = new Set<WebSocket>();
      userMikoSockets.set(userId, mikoSet);
    }
    while (mikoSet.size >= 2) {
      const oldest = mikoSet.values().next().value as WebSocket | undefined;
      if (!oldest) break;
      mikoSet.delete(oldest);
      try {
        oldest.close(4008, 'Too many connections');
      } catch {
        try {
          oldest.terminate();
        } catch {
          // ignore
        }
      }
    }
    mikoSet.add(clientWs);
    clientWs.once('close', () => {
      const s = userMikoSockets.get(userId);
      if (s) {
        s.delete(clientWs);
        if (s.size === 0) {
          userMikoSockets.delete(userId);
        }
      }
    });
    const apiKey = getDeepgramApiKey();
    if (!apiKey) {
      sendEndedAndClose(clientWs, 'unavailable');
      return;
    }

    const cfg = getPlatformConfig();
    if (!cfg.mikoVoiceEnabled) {
      sendEndedAndClose(clientWs, 'disabled');
      return;
    }

    const usedTodayAtStart = getUserUsedSecondsToday(userId);
    const startQuota = resolveEffectiveUserQuota(userId, cfg);
    const dailyCapSeconds = startQuota.dailyMinutes === 0 ? Infinity : startQuota.dailyMinutes * 60;
    const initialRemainingDaily =
      dailyCapSeconds === Infinity ? startQuota.maxCallMinutes * 60 : Math.max(0, dailyCapSeconds - usedTodayAtStart);

    if (dailyCapSeconds !== Infinity && initialRemainingDaily <= 0) {
      sendEndedAndClose(clientWs, 'limit');
      return;
    }

    if (activeCallsByUser.has(userId) || activeCallsByUser.size >= MAX_CONCURRENT_CALLS) {
      sendEndedAndClose(clientWs, 'busy');
      return;
    }

    const sessionEntry: ActiveCallEntry = {
      userId,
      clientWs,
      dgWs: null,
      startedAt: Date.now(),
    };
    activeCallsByUser.set(userId, sessionEntry);

    let ended = false;
    let settingsSent = false;
    let readyAt = 0;
    let currentLang = 'en';
    let listenMode: 'flux' | 'nova' = 'flux';
    let lastForceEndTurnAt = 0;
    let firstUnsupportedNoticeSent = false;
    let agentSpeaking = false;
    let lastUserActivityAt = Date.now();
    // Deepgram does not always send AgentStartedSpeaking, so "Miko is talking" is also tracked from her audio.
    let lastAgentAudioAt = 0;
    let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
    let limitTimer: ReturnType<typeof setInterval> | null = null;
    const userLines: string[] = [];
    const assistantLines: string[] = [];

    const endCall = (reason: 'hangup' | 'limit' | 'silence' | 'error' | 'closed', notifyClient = true) => {
      if (ended) return;
      ended = true;

      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
      }
      if (limitTimer) {
        clearInterval(limitTimer);
        limitTimer = null;
      }

      if (activeCallsByUser.get(userId) === sessionEntry) {
        activeCallsByUser.delete(userId);
      }

      if (notifyClient && clientWs.readyState === WebSocket.OPEN) {
        sendJson(clientWs, { type: 'ended', reason });
      }

      try {
        if (sessionEntry.dgWs && sessionEntry.dgWs.readyState !== WebSocket.CLOSED) {
          sessionEntry.dgWs.close(1000, 'Call ended');
        }
      } catch {
        // ignore close failure
      }

      try {
        if (clientWs.readyState !== WebSocket.CLOSED) {
          clientWs.close(1000, reason);
        }
      } catch {
        // ignore close failure
      }

      if (readyAt > 0) {
        const elapsedSeconds = Math.max(0, Math.ceil((Date.now() - readyAt) / 1000));
        if (elapsedSeconds > 0) {
          const day = getKarachiDayString();
          try {
            db.prepare(
              `INSERT INTO miko_voice_usage (user_id, day, seconds) VALUES (?, ?, ?)
               ON CONFLICT(user_id, day) DO UPDATE SET seconds = miko_voice_usage.seconds + excluded.seconds`
            ).run(userId, day, elapsedSeconds);
            persistMikoVoiceUsageToCloudBg(userId, day);
          } catch (err) {
            console.warn('[miko-voice] usage persist failed:', err instanceof Error ? err.message : err);
          }

          const durationLabel = formatCallLogDuration(elapsedSeconds);
          void insertCompanionCallLogMessage({
            userId,
            text: `📞 Voice call with Miko · ${durationLabel}`,
          }).catch(() => {});
        }

        if (userLines.length >= 1 && assistantLines.length >= 1) {
          const userText = userLines.join('\n').slice(0, 1500);
          const assistantText = assistantLines.join('\n').slice(0, 1500);
          void rememberFromTurn({
            userId,
            userText,
            assistantText,
            conversationId: 'miko-voice-call',
          }).catch(() => {});
        }
      }
    };

    const dgWs = new WebSocket(DEEPGRAM_AGENT_URL, {
      headers: {
        Authorization: `Token ${apiKey}`,
      },
    });
    sessionEntry.dgWs = dgWs;

    const useNovaListen = () => {
      if (listenMode === 'nova') return;
      listenMode = 'nova';
      if (dgWs.readyState === WebSocket.OPEN) {
        dgWs.send(MIKO_NOVA_LISTEN);
      }
    };

    dgWs.on('open', () => {
      if (ended) {
        try {
          dgWs.close(1000);
        } catch {
          // ignore
        }
        return;
      }

      dgWs.send(
        JSON.stringify({
          type: 'Settings',
          audio: {
            input: { encoding: 'linear16', sample_rate: 16000 },
            output: { encoding: 'linear16', sample_rate: 24000, container: 'none' },
          },
          agent: MIKO_AGENT_CONFIG,
        })
      );
      settingsSent = true;
    });

    dgWs.on('message', async (data: RawData, isBinary: boolean) => {
      if (ended) return;

      if (isBinary) {
        lastAgentAudioAt = Date.now();
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: true });
        }
        return;
      }

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawDataToString(data)) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';
      if (!type || IGNORED_DEEPGRAM_TYPES.has(type)) {
        return;
      }

      if (type === 'SettingsApplied') {
        const displayName = (profile.display_name || profile.username || 'Friend').trim().slice(0, 80);
        const timeOfDay = getUserTimeOfDayLabel();
        let memoryBlock = '';
        try {
          const memory = await recallUserMemory({ userId });
          memoryBlock = (memory?.promptBlock || '').trim().slice(0, 1500);
        } catch {
          memoryBlock = '';
        }
        if (ended || dgWs.readyState !== WebSocket.OPEN || clientWs.readyState !== WebSocket.OPEN) {
          return;
        }

        const promptText = [
          `USER CONTEXT: The user's name is ${displayName}.`,
          `Time of day for the user: ${timeOfDay}.`,
          memoryBlock ? `${memoryBlock}.` : '',
          'Call them by name sometimes.',
        ]
          .filter(Boolean)
          .join(' ');

        dgWs.send(
          JSON.stringify({
            type: 'UpdatePrompt',
            prompt: promptText,
          })
        );

        if (uiLang && !MIKO_FLUX_STT_LANGS.has(uiLang)) {
          useNovaListen();
        }

        const latestCfg = getPlatformConfig();
        const usedNow = getUserUsedSecondsToday(userId);
        const readyQuota = resolveEffectiveUserQuota(userId, latestCfg);
        const dailyCap = readyQuota.dailyMinutes === 0 ? Infinity : readyQuota.dailyMinutes * 60;
        const maxCallSecs = readyQuota.maxCallMinutes * 60;
        const remainingDaily =
          dailyCap === Infinity ? maxCallSecs : Math.max(0, dailyCap - usedNow);

        if (dailyCap !== Infinity && remainingDaily <= 0) {
          endCall('limit');
          return;
        }

        readyAt = Date.now();
        lastUserActivityAt = readyAt;

        sendJson(clientWs, {
          type: 'ready',
          remainingSeconds: remainingDaily,
          pitchEn: latestCfg.mikoVoicePitchEn,
          pitchOther: latestCfg.mikoVoicePitchOther,
        });
        sendJson(clientWs, { type: 'lang', lang: currentLang });

        keepAliveTimer = setInterval(() => {
          if (!ended && dgWs.readyState === WebSocket.OPEN) {
            dgWs.send(JSON.stringify({ type: 'KeepAlive' }));
          }
        }, KEEPALIVE_INTERVAL_MS);

        const silenceLimitMs = latestCfg.mikoVoiceSilenceSeconds * 1000;
        limitTimer = setInterval(() => {
          if (ended) return;
          const elapsedSecs = Math.floor((Date.now() - readyAt) / 1000);
          if (elapsedSecs >= maxCallSecs) {
            endCall('limit');
            return;
          }
          if (dailyCap !== Infinity && elapsedSecs >= remainingDaily) {
            endCall('limit');
            return;
          }
          // Silence = nobody talked: count from the later of the user's last words and Miko's last audio,
          // so a long answer from Miko no longer ends the call with "silence" while she is still speaking.
          if (!agentSpeaking && Date.now() - Math.max(lastUserActivityAt, lastAgentAudioAt) >= silenceLimitMs) {
            endCall('silence');
          }
        }, TICK_INTERVAL_MS);

        return;
      }

      if (type === 'FunctionCallRequest') {
        const fns = Array.isArray(msg.functions)
          ? (msg.functions as Array<{ id?: unknown; name?: unknown; arguments?: unknown }>)
          : [];

        for (const fn of fns) {
          const fnId = typeof fn.id === 'string' ? fn.id : '';
          const fnName = typeof fn.name === 'string' ? fn.name : '';

          if (fnName === 'set_language') {
            const rawLang = normalizeLanguageArg(fn.arguments);
            // Urdu / Hindi / Punjabi are one spoken language for Miko; the script follows the user's region.
            const lang =
              rawLang === 'ur' || rawLang === 'hi' || rawLang === 'pa'
                ? prefersHindiScript
                  ? 'hi'
                  : 'ur'
                : rawLang;
            if (!MIKO_FLUX_STT_LANGS.has(lang)) {
              useNovaListen();
            }
            let contentObj: Record<string, unknown>;

            if (MIKO_NO_VOICE_ENGLISH.has(lang)) {
              if (currentLang !== 'en') {
                dgWs.send(
                  JSON.stringify({
                    type: 'UpdateSpeak',
                    speak: {
                      provider: MIKO_ENGLISH_VOICE,
                    },
                  })
                );
                currentLang = 'en';
              }
              const instruction =
                "That language's voice is not available on calls yet. Reply in simple, easy English, never in that language's script." +
                (!firstUnsupportedNoticeSent
                  ? ' Add one short sweet line that on calls you cannot speak that language yet, so you will talk in English.'
                  : ' Do not repeat the apology.');
              firstUnsupportedNoticeSent = true;
              contentObj = {
                ok: false,
                voice_language: 'en',
                instruction,
              };
            } else if (MIKO_VOICES[lang]) {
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
            } else {
              if (currentLang !== 'en') {
                dgWs.send(
                  JSON.stringify({
                    type: 'UpdateSpeak',
                    speak: {
                      provider: MIKO_ENGLISH_VOICE,
                    },
                  })
                );
                currentLang = 'en';
              }
              const instruction =
                "That language's voice is not available on calls. Reply in simple, easy English, never in that script." +
                (!firstUnsupportedNoticeSent
                  ? ' Add one short sweet line that on calls you can only talk in English and supported languages right now.'
                  : ' Do not repeat the apology.');
              firstUnsupportedNoticeSent = true;
              contentObj = {
                ok: false,
                voice_language: 'en',
                instruction,
              };
            }

            dgWs.send(
              JSON.stringify({
                type: 'FunctionCallResponse',
                id: fnId,
                name: fnName,
                content: JSON.stringify(contentObj),
              })
            );
            sendJson(clientWs, { type: 'lang', lang: currentLang });
          } else {
            dgWs.send(
              JSON.stringify({
                type: 'FunctionCallResponse',
                id: fnId,
                name: fnName,
                content: JSON.stringify({ ok: false, error: 'Unsupported function' }),
              })
            );
          }
        }
        return;
      }

      if (type === 'ConversationText') {
        const role = msg.role === 'user' ? 'user' : 'assistant';
        const content = typeof msg.content === 'string' ? msg.content.trim() : '';
        if (role === 'user') {
          lastUserActivityAt = Date.now();
          if (content && userLines.length < 200) {
            userLines.push(content);
          }
        } else if (content && assistantLines.length < 200) {
          assistantLines.push(content);
        }
        sendJson(clientWs, { type: 'ConversationText', role, content: typeof msg.content === 'string' ? msg.content : '' });
        return;
      }

      if (type === 'UserStartedSpeaking') {
        lastUserActivityAt = Date.now();
        agentSpeaking = false;
        sendJson(clientWs, { type: 'UserStartedSpeaking' });
        return;
      }

      if (type === 'AgentThinking') {
        sendJson(clientWs, { type: 'AgentThinking' });
        return;
      }

      if (type === 'AgentStartedSpeaking') {
        agentSpeaking = true;
        sendJson(clientWs, { type: 'AgentStartedSpeaking' });
        return;
      }

      if (type === 'AgentAudioDone') {
        agentSpeaking = false;
        sendJson(clientWs, { type: 'AgentAudioDone' });
        return;
      }

      if (type === 'Error') {
        const errDesc =
          typeof msg.description === 'string'
            ? msg.description
            : typeof msg.message === 'string'
              ? msg.message
              : 'Deepgram voice agent error';
        console.warn('[miko-voice] Deepgram error:', errDesc.slice(0, 300));
        endCall('error');
      }
    });

    dgWs.on('error', () => {
      if (ended) return;
      console.warn('[miko-voice] Deepgram WebSocket connection error');
      endCall('error');
    });

    dgWs.on('close', () => {
      if (!ended) {
        endCall('error');
      }
    });

    clientWs.on('message', (data: RawData, isBinary: boolean) => {
      if (ended) return;

      if (isBinary) {
        if (settingsSent && dgWs.readyState === WebSocket.OPEN) {
          dgWs.send(data, { binary: true });
        }
        return;
      }

      try {
        const parsed = JSON.parse(rawDataToString(data)) as { type?: unknown };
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
      } catch {
        // ignore non-JSON client text frames
      }
    });

    clientWs.on('close', () => {
      if (!ended) {
        endCall('closed', false);
      }
    });

    clientWs.on('error', () => {
      if (!ended) {
        endCall('closed', false);
      }
    });
  });
}
