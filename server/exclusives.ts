import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { db, EXCLUSIVES_DIR } from './db.ts';
import {
  deleteExclusiveFromCloudBg,
  persistExclusiveToCloud,
  syncExclusiveToCloudBg,
  syncExclusivesCatalogToCloudBg,
} from './cloudSync.ts';

const execFileAsync = promisify(execFile);

const PUBLIC_EXCLUSIVES_DIR = path.resolve(process.cwd(), 'public', 'exclusives');
const MAX_EXCLUSIVE_BYTES = 1024 * 1024; // 1 MB max upload per custom emoji

export interface ExclusiveEmojiRow {
  id: string;
  shortcode: string;
  name: string;
  category: string;
  keywords: string;
  mime_type: string;
  image_filename: string;
  image_data_base64: string;
  sort_order: number;
  is_beta: number;
  is_active: number;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ExclusiveEmojiDto {
  id: string;
  shortcode: string;
  slug: string;
  name: string;
  category: string;
  keywords: string[];
  mimeType: string;
  imageUrl: string;
  sortOrder: number;
  isBeta: boolean;
  isActive: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface DefaultExclusiveSeed {
  id: string;
  shortcode: string;
  name: string;
  category: string;
  keywords: string;
  filename: string;
  isBeta: number;
  sortOrder: number;
}

export const DEFAULT_EXCLUSIVE_SEEDS: DefaultExclusiveSeed[] = [
  // Popular Brands
  {
    id: 'p2px-telegram',
    shortcode: ':p2p_telegram:',
    name: 'Telegram',
    category: 'Brands',
    keywords: 'telegram tg chat messenger brand',
    filename: 'telegram.webp',
    isBeta: 0,
    sortOrder: 10,
  },
  {
    id: 'p2px-whatsapp',
    shortcode: ':p2p_whatsapp:',
    name: 'WhatsApp',
    category: 'Brands',
    keywords: 'whatsapp wa green chat brand',
    filename: 'whatsapp.webp',
    isBeta: 0,
    sortOrder: 20,
  },
  {
    id: 'p2px-youtube',
    shortcode: ':p2p_youtube:',
    name: 'YouTube',
    category: 'Brands',
    keywords: 'youtube yt video play brand',
    filename: 'youtube.webp',
    isBeta: 0,
    sortOrder: 30,
  },
  {
    id: 'p2px-discord',
    shortcode: ':p2p_discord:',
    name: 'Discord',
    category: 'Brands',
    keywords: 'discord gaming voice brand',
    filename: 'discord.webp',
    isBeta: 0,
    sortOrder: 40,
  },
  {
    id: 'p2px-x',
    shortcode: ':p2p_x:',
    name: 'X',
    category: 'Brands',
    keywords: 'x twitter social brand',
    filename: 'x.webp',
    isBeta: 0,
    sortOrder: 50,
  },
  {
    id: 'p2px-instagram',
    shortcode: ':p2p_instagram:',
    name: 'Instagram',
    category: 'Brands',
    keywords: 'instagram ig photo social brand',
    filename: 'instagram.webp',
    isBeta: 0,
    sortOrder: 60,
  },
  {
    id: 'p2px-tiktok',
    shortcode: ':p2p_tiktok:',
    name: 'TikTok',
    category: 'Brands',
    keywords: 'tiktok video music brand',
    filename: 'tiktok.webp',
    isBeta: 0,
    sortOrder: 70,
  },
  {
    id: 'p2px-github',
    shortcode: ':p2p_github:',
    name: 'GitHub',
    category: 'Brands',
    keywords: 'github git code dev brand',
    filename: 'github.webp',
    isBeta: 0,
    sortOrder: 80,
  },

  // Crypto & Finance
  {
    id: 'p2px-btc',
    shortcode: ':p2p_btc:',
    name: 'Bitcoin',
    category: 'Crypto',
    keywords: 'bitcoin btc crypto coin sats',
    filename: 'btc.webp',
    isBeta: 0,
    sortOrder: 90,
  },
  {
    id: 'p2px-eth',
    shortcode: ':p2p_eth:',
    name: 'Ethereum',
    category: 'Crypto',
    keywords: 'ethereum eth crypto web3',
    filename: 'eth.webp',
    isBeta: 0,
    sortOrder: 100,
  },
  {
    id: 'p2px-usdt',
    shortcode: ':p2p_usdt:',
    name: 'USDT',
    category: 'Crypto',
    keywords: 'usdt tether stablecoin crypto dollar',
    filename: 'usdt.webp',
    isBeta: 0,
    sortOrder: 110,
  },
  {
    id: 'p2px-usd',
    shortcode: ':p2p_usd:',
    name: 'USD',
    category: 'Crypto',
    keywords: 'usd dollar cash currency money finance',
    filename: 'usd.webp',
    isBeta: 0,
    sortOrder: 120,
  },
  {
    id: 'p2px-sol',
    shortcode: ':p2p_sol:',
    name: 'Solana',
    category: 'Crypto',
    keywords: 'solana sol crypto',
    filename: 'sol.webp',
    isBeta: 0,
    sortOrder: 130,
  },
  {
    id: 'p2px-ton',
    shortcode: ':p2p_ton:',
    name: 'TON',
    category: 'Crypto',
    keywords: 'ton toncoin telegram crypto',
    filename: 'ton.webp',
    isBeta: 0,
    sortOrder: 140,
  },

  // Anime Character Faces (Beta)
  {
    id: 'p2px-oreki-chill',
    shortcode: ':p2p_oreki_chill:',
    name: 'Oreki Chill',
    category: 'Anime Faces',
    keywords: 'hyouka oreki houtarou anime face chill calm beta',
    filename: 'oreki_chill.webp',
    isBeta: 1,
    sortOrder: 150,
  },
  {
    id: 'p2px-chitanda-curious',
    shortcode: ':p2p_chitanda_curious:',
    name: 'Chitanda Curious',
    category: 'Anime Faces',
    keywords: 'hyouka chitanda eru anime face curious kininarimasu beta',
    filename: 'chitanda_curious.webp',
    isBeta: 1,
    sortOrder: 160,
  },
  {
    id: 'p2px-fukube-grin',
    shortcode: ':p2p_fukube_grin:',
    name: 'Fukube Wink',
    category: 'Anime Faces',
    keywords: 'hyouka fukube satoshi anime face smirk wink grin beta',
    filename: 'fukube_grin.webp',
    isBeta: 1,
    sortOrder: 170,
  },
  {
    id: 'p2px-ibara-pout',
    shortcode: ':p2p_ibara_pout:',
    name: 'Ibara Pout',
    category: 'Anime Faces',
    keywords: 'hyouka ibara mayaka anime face pout blush beta',
    filename: 'ibara_pout.webp',
    isBeta: 1,
    sortOrder: 180,
  },
  {
    id: 'p2px-anime-sparkle',
    shortcode: ':p2p_anime_sparkle:',
    name: 'Anime Sparkle',
    category: 'Anime Faces',
    keywords: 'anime face sparkle star happy excited beta',
    filename: 'anime_sparkle.webp',
    isBeta: 1,
    sortOrder: 190,
  },
];

export function normalizeShortcode(raw: string): string | null {
  let inner = raw.trim().toLowerCase().replace(/^:+|:+$/g, '');
  inner = inner.replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!inner) return null;
  if (!inner.startsWith('p2p_')) {
    inner = `p2p_${inner}`;
  }
  inner = inner.slice(0, 36).replace(/_+$/g, '');
  if (!/^p2p_[a-z0-9_]{2,32}$/.test(inner)) {
    return null;
  }
  return `:${inner}:`;
}

export function shortcodeToSlug(shortcode: string): string {
  return shortcode.replace(/^:+|:+$/g, '');
}

export function isValidExclusiveShortcode(value: string): boolean {
  return /^:p2p_[a-z0-9_]{2,32}:$/.test(value);
}

export function serializeExclusiveEmoji(row: ExclusiveEmojiRow): ExclusiveEmojiDto {
  const slug = shortcodeToSlug(row.shortcode);
  return {
    id: row.id,
    shortcode: row.shortcode,
    slug,
    name: row.name,
    category: row.category,
    keywords: row.keywords
      .split(/[\s,]+/)
      .map((k) => k.trim())
      .filter(Boolean),
    mimeType: row.mime_type,
    imageUrl: `/api/exclusives/asset/${slug}?v=${row.version || 1}`,
    sortOrder: Number(row.sort_order || 0),
    isBeta: Boolean(row.is_beta),
    isActive: Boolean(row.is_active),
    version: Number(row.version || 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readPublicAssetBase64(filename: string): string {
  const p = path.resolve(PUBLIC_EXCLUSIVES_DIR, path.basename(filename));
  if (fs.existsSync(p)) {
    return fs.readFileSync(p).toString('base64');
  }
  return '';
}

function seedMissingDefaultRows(markSettingFlag: boolean): number {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO p2p_exclusive_emojis (
      id, shortcode, name, category, keywords, mime_type, image_filename,
      image_data_base64, sort_order, is_beta, is_active, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`
  );

  let inserted = 0;
  for (const item of DEFAULT_EXCLUSIVE_SEEDS) {
    const base64 = readPublicAssetBase64(item.filename);
    const res = stmt.run(
      item.id,
      item.shortcode,
      item.name,
      item.category,
      item.keywords,
      'image/webp',
      item.filename,
      base64,
      item.sortOrder,
      item.isBeta,
      now,
      now
    );
    if (Number(res.changes || 0) > 0) {
      inserted += 1;
      syncExclusiveToCloudBg(item.id);
    }
  }

  if (markSettingFlag) {
    db.prepare(
      `INSERT INTO platform_settings (key, value, updated_at)
       VALUES ('exclusives_default_seeded_v1', 'true', ?)
       ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = excluded.updated_at`
    ).run(now);
  }

  return inserted;
}

export function ensureDefaultExclusivesSeeded(): void {
  const flag = db
    .prepare("SELECT value FROM platform_settings WHERE key = 'exclusives_default_seeded_v1'")
    .get() as { value?: string } | undefined;

  const existingCount = Number(
    (db.prepare('SELECT COUNT(*) AS cnt FROM p2p_exclusive_emojis').get() as { cnt: number })?.cnt || 0
  );

  if (flag?.value === 'true' || existingCount > 0) {
    // Ensure base64 cache is populated for built-in rows if missing
    if (existingCount > 0) {
      const missingB64 = db
        .prepare("SELECT id, image_filename FROM p2p_exclusive_emojis WHERE length(image_data_base64) = 0")
        .all() as { id: string; image_filename: string }[];
      for (const row of missingB64) {
        const b64 = readPublicAssetBase64(row.image_filename);
        if (b64) {
          db.prepare('UPDATE p2p_exclusive_emojis SET image_data_base64 = ? WHERE id = ?').run(b64, row.id);
        }
      }
    }
    return;
  }

  seedMissingDefaultRows(true);
}

export function restoreMissingDefaultExclusives(): number {
  return seedMissingDefaultRows(true);
}

export function listPublicExclusiveEmojis(): ExclusiveEmojiDto[] {
  ensureDefaultExclusivesSeeded();
  const rows = db
    .prepare(
      `SELECT * FROM p2p_exclusive_emojis
       WHERE is_active = 1
       ORDER BY sort_order ASC, created_at ASC`
    )
    .all() as unknown as ExclusiveEmojiRow[];
  return rows.map(serializeExclusiveEmoji);
}

export function listAllExclusiveEmojisAdmin(): ExclusiveEmojiDto[] {
  ensureDefaultExclusivesSeeded();
  const rows = db
    .prepare(
      `SELECT * FROM p2p_exclusive_emojis
       ORDER BY sort_order ASC, created_at ASC`
    )
    .all() as unknown as ExclusiveEmojiRow[];
  return rows.map(serializeExclusiveEmoji);
}

export function resolveExclusiveAssetBySlug(slug: string): {
  buffer: Buffer;
  mimeType: string;
  etag: string;
} | null {
  const cleanSlug = slug.trim().toLowerCase().replace(/^:+|:+$/g, '');
  if (!/^[a-z0-9_]{2,40}$/.test(cleanSlug)) return null;
  const shortcode = `:${cleanSlug}:`;

  const row = db
    .prepare('SELECT * FROM p2p_exclusive_emojis WHERE shortcode = ?')
    .get(shortcode) as unknown as ExclusiveEmojiRow | undefined;
  if (!row) return null;

  const safeFilename = path.basename(row.image_filename);
  const diskPath = path.resolve(EXCLUSIVES_DIR, safeFilename);
  const publicPath = path.resolve(PUBLIC_EXCLUSIVES_DIR, safeFilename);

  let buffer: Buffer | null = null;
  if (diskPath.startsWith(EXCLUSIVES_DIR + path.sep) && fs.existsSync(diskPath)) {
    buffer = fs.readFileSync(diskPath);
  } else if (row.image_data_base64) {
    buffer = Buffer.from(row.image_data_base64, 'base64');
    try {
      fs.mkdirSync(EXCLUSIVES_DIR, { recursive: true });
      fs.writeFileSync(diskPath, buffer);
    } catch {
      // Non-fatal disk cache write
    }
  } else if (publicPath.startsWith(PUBLIC_EXCLUSIVES_DIR + path.sep) && fs.existsSync(publicPath)) {
    buffer = fs.readFileSync(publicPath);
  }

  if (!buffer || buffer.length === 0) return null;

  return {
    buffer,
    mimeType: row.mime_type || 'image/webp',
    etag: `W/"${cleanSlug}-v${row.version || 1}-${buffer.length}"`,
  };
}

export function detectAllowedEmojiImage(buffer: Buffer): { mime: 'image/png' | 'image/webp'; ext: '.png' | '.webp' } | null {
  if (!buffer || buffer.length < 16 || buffer.length > MAX_EXCLUSIVE_BYTES) return null;

  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }

  // WebP magic bytes: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: '.webp' };
  }

  return null;
}

export async function optimizeEmojiImageBuffer(
  rawBuffer: Buffer,
  detected: { mime: 'image/png' | 'image/webp'; ext: '.png' | '.webp' }
): Promise<{ buffer: Buffer; mimeType: 'image/webp' | 'image/png'; ext: '.webp' | '.png' }> {
  const tmpIn = path.resolve(EXCLUSIVES_DIR, `tmp-${crypto.randomUUID()}${detected.ext}`);
  const tmpOut = path.resolve(EXCLUSIVES_DIR, `tmp-${crypto.randomUUID()}.webp`);
  try {
    fs.mkdirSync(EXCLUSIVES_DIR, { recursive: true });
    fs.writeFileSync(tmpIn, rawBuffer);
    await execFileAsync('convert', [
      tmpIn,
      '-auto-orient',
      '-alpha', 'on',
      '-background', 'none',
      '-resize', '128x128>',
      '-define', 'webp:lossless=false',
      '-quality', '92',
      tmpOut,
    ]);
    const optimized = fs.readFileSync(tmpOut);
    if (optimized.length > 0 && optimized.length <= MAX_EXCLUSIVE_BYTES) {
      return { buffer: optimized, mimeType: 'image/webp', ext: '.webp' };
    }
  } catch {
    // Fallback cleanly to validated raw PNG/WebP if ImageMagick fails
  } finally {
    try { fs.unlinkSync(tmpIn); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpOut); } catch { /* ignore */ }
  }

  return { buffer: rawBuffer, mimeType: detected.mime, ext: detected.ext };
}

export async function createExclusiveEmojiAdmin(input: {
  name: string;
  shortcode?: string;
  category: string;
  keywords?: string;
  isBeta?: boolean;
  isActive?: boolean;
  fileBuffer: Buffer;
}): Promise<ExclusiveEmojiDto> {
  const detected = detectAllowedEmojiImage(input.fileBuffer);
  if (!detected) {
    throw new Error('Only transparent PNG or WebP emoji images up to 1 MB are supported.');
  }

  const cleanName = input.name.trim().slice(0, 48);
  if (!cleanName) {
    throw new Error('Emoji name is required.');
  }

  const cleanCategory = (input.category.trim() || 'Brands').slice(0, 32);
  const shortcodeCandidate = normalizeShortcode(input.shortcode?.trim() || cleanName);
  if (!shortcodeCandidate) {
    throw new Error('Shortcode must contain letters or numbers (e.g., :p2p_custom:).');
  }

  const dup = db
    .prepare('SELECT id FROM p2p_exclusive_emojis WHERE shortcode = ?')
    .get(shortcodeCandidate) as { id: string } | undefined;
  if (dup) {
    throw new Error(`Shortcode ${shortcodeCandidate} already exists.`);
  }

  const optimized = await optimizeEmojiImageBuffer(input.fileBuffer, detected);
  const id = `p2px-${crypto.randomUUID().slice(0, 12)}`;
  const slug = shortcodeToSlug(shortcodeCandidate);
  const filename = `${slug}-${Date.now()}${optimized.ext}`;
  const diskPath = path.resolve(EXCLUSIVES_DIR, filename);
  fs.writeFileSync(diskPath, optimized.buffer);

  const maxSortRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM p2p_exclusive_emojis')
    .get() as { m: number };
  const nextSort = Number(maxSortRow?.m || 0) + 10;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO p2p_exclusive_emojis (
      id, shortcode, name, category, keywords, mime_type, image_filename,
      image_data_base64, sort_order, is_beta, is_active, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(
    id,
    shortcodeCandidate,
    cleanName,
    cleanCategory,
    (input.keywords || '').trim().slice(0, 200),
    optimized.mimeType,
    filename,
    optimized.buffer.toString('base64'),
    nextSort,
    input.isBeta ? 1 : 0,
    input.isActive === false ? 0 : 1,
    now,
    now
  );

  await persistExclusiveToCloud(id).catch(() => {});
  const row = db
    .prepare('SELECT * FROM p2p_exclusive_emojis WHERE id = ?')
    .get(id) as unknown as ExclusiveEmojiRow;
  return serializeExclusiveEmoji(row);
}

export async function updateExclusiveEmojiAdmin(
  id: string,
  input: {
    name?: string;
    shortcode?: string;
    category?: string;
    keywords?: string;
    isBeta?: boolean;
    isActive?: boolean;
    sortOrder?: number;
    fileBuffer?: Buffer | null;
  }
): Promise<ExclusiveEmojiDto> {
  const existing = db
    .prepare('SELECT * FROM p2p_exclusive_emojis WHERE id = ?')
    .get(id) as unknown as ExclusiveEmojiRow | undefined;
  if (!existing) {
    throw new Error('Exclusive emoji not found.');
  }

  let nextShortcode = existing.shortcode;
  if (typeof input.shortcode === 'string' && input.shortcode.trim()) {
    const normalized = normalizeShortcode(input.shortcode);
    if (!normalized) {
      throw new Error('Invalid shortcode format. Use letters, numbers, and underscores.');
    }
    if (normalized !== existing.shortcode) {
      const clash = db
        .prepare('SELECT id FROM p2p_exclusive_emojis WHERE shortcode = ? AND id <> ?')
        .get(normalized, id) as { id: string } | undefined;
      if (clash) {
        throw new Error(`Shortcode ${normalized} is already in use.`);
      }
      nextShortcode = normalized;
    }
  }

  const nextName =
    typeof input.name === 'string' && input.name.trim()
      ? input.name.trim().slice(0, 48)
      : existing.name;
  const nextCategory =
    typeof input.category === 'string' && input.category.trim()
      ? input.category.trim().slice(0, 32)
      : existing.category;
  const nextKeywords =
    typeof input.keywords === 'string'
      ? input.keywords.trim().slice(0, 200)
      : existing.keywords;
  const nextBeta = typeof input.isBeta === 'boolean' ? (input.isBeta ? 1 : 0) : existing.is_beta;
  const nextActive = typeof input.isActive === 'boolean' ? (input.isActive ? 1 : 0) : existing.is_active;
  const nextSort =
    typeof input.sortOrder === 'number' && Number.isFinite(input.sortOrder)
      ? Math.floor(input.sortOrder)
      : existing.sort_order;

  let nextMime = existing.mime_type;
  let nextFilename = existing.image_filename;
  let nextBase64 = existing.image_data_base64;
  let nextVersion = existing.version || 1;

  if (input.fileBuffer && input.fileBuffer.length > 0) {
    const detected = detectAllowedEmojiImage(input.fileBuffer);
    if (!detected) {
      throw new Error('Only transparent PNG or WebP emoji images up to 1 MB are supported.');
    }
    const optimized = await optimizeEmojiImageBuffer(input.fileBuffer, detected);
    const slug = shortcodeToSlug(nextShortcode);
    nextFilename = `${slug}-${Date.now()}${optimized.ext}`;
    fs.writeFileSync(path.resolve(EXCLUSIVES_DIR, nextFilename), optimized.buffer);
    nextMime = optimized.mimeType;
    nextBase64 = optimized.buffer.toString('base64');
    nextVersion += 1;

    // Clean up old custom disk file (never touch public/exclusives built-in source)
    const oldDiskPath = path.resolve(EXCLUSIVES_DIR, path.basename(existing.image_filename));
    if (oldDiskPath.startsWith(EXCLUSIVES_DIR + path.sep) && fs.existsSync(oldDiskPath)) {
      try { fs.unlinkSync(oldDiskPath); } catch { /* ignore */ }
    }
  } else if (nextShortcode !== existing.shortcode) {
    nextVersion += 1;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE p2p_exclusive_emojis
     SET shortcode = ?,
         name = ?,
         category = ?,
         keywords = ?,
         mime_type = ?,
         image_filename = ?,
         image_data_base64 = ?,
         sort_order = ?,
         is_beta = ?,
         is_active = ?,
         version = ?,
         updated_at = ?
     WHERE id = ?`
  ).run(
    nextShortcode,
    nextName,
    nextCategory,
    nextKeywords,
    nextMime,
    nextFilename,
    nextBase64,
    nextSort,
    nextBeta,
    nextActive,
    nextVersion,
    now,
    id
  );

  await persistExclusiveToCloud(id).catch(() => {});
  const updated = db
    .prepare('SELECT * FROM p2p_exclusive_emojis WHERE id = ?')
    .get(id) as unknown as ExclusiveEmojiRow;
  return serializeExclusiveEmoji(updated);
}

export function reorderExclusivesAdmin(orderedIds: string[]): ExclusiveEmojiDto[] {
  const cleanIds = orderedIds.filter((id) => typeof id === 'string' && id.trim().length > 0);
  const now = new Date().toISOString();
  const stmt = db.prepare(
    'UPDATE p2p_exclusive_emojis SET sort_order = ?, updated_at = ? WHERE id = ?'
  );

  db.exec('BEGIN IMMEDIATE;');
  try {
    cleanIds.forEach((id, idx) => {
      stmt.run((idx + 1) * 10, now, id);
    });
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  syncExclusivesCatalogToCloudBg();

  return listAllExclusiveEmojisAdmin();
}

export function deleteExclusiveEmojiAdmin(id: string): boolean {
  const existing = db
    .prepare('SELECT id, image_filename FROM p2p_exclusive_emojis WHERE id = ?')
    .get(id) as { id: string; image_filename: string } | undefined;
  if (!existing) return false;

  db.prepare('DELETE FROM p2p_exclusive_emojis WHERE id = ?').run(id);
  deleteExclusiveFromCloudBg(id);

  const diskPath = path.resolve(EXCLUSIVES_DIR, path.basename(existing.image_filename));
  if (diskPath.startsWith(EXCLUSIVES_DIR + path.sep) && fs.existsSync(diskPath)) {
    try { fs.unlinkSync(diskPath); } catch { /* ignore */ }
  }
  return true;
}
