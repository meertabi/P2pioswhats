import path from 'node:path';
import JSZip from 'jszip';

export const MAX_EPUB_BYTES = 50 * 1024 * 1024; // 50 MB

export const SUPPORTED_LANGUAGES = [
  'English',
  'Urdu',
  'Hindi',
  'Japanese',
  'Chinese',
  'German',
  'French',
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export interface EpubAssetCounts {
  images: number;
  stylesheets: number;
  fonts: number;
  htmlChapters: number;
  totalFiles: number;
}

export interface EpubSegment {
  id: string;
  index: number;
  tagName: string;
  openTag: string;
  closeTag: string;
  sourceHtml: string;
  plainText: string;
  translatedHtml: string | null;
  failed?: boolean;
}

export interface EpubChapter {
  index: number;
  id: string;
  href: string;
  zipPath: string;
  title: string;
  templateHtml: string;
  segments: EpubSegment[];
  status: 'pending' | 'translating' | 'done' | 'error';
  translatedCount: number;
}

export interface ParsedEpubPackage {
  title: string;
  author: string;
  opfLanguage: string;
  detectedLanguage: SupportedLanguage;
  opfPath: string;
  coverZipPath: string | null;
  coverMime: string | null;
  coverData: Buffer | null;
  assetCounts: EpubAssetCounts;
  chapters: EpubChapter[];
}

export function getBcp47Code(lang: SupportedLanguage): string {
  switch (lang) {
    case 'Urdu':
      return 'ur';
    case 'Hindi':
      return 'hi';
    case 'Japanese':
      return 'ja';
    case 'Chinese':
      return 'zh-CN';
    case 'German':
      return 'de';
    case 'French':
      return 'fr';
    case 'English':
    default:
      return 'en';
  }
}

export function isRtlLanguage(lang: string): boolean {
  return lang === 'Urdu';
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripTags(html: string): string {
  return decodeXmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips ruby furigana annotations cleanly so base kanji/text stays fluent without duplicated readings.
 */
export function stripRubyFurigana(html: string): string {
  return html
    .replace(/<rt\b[^>]*>[\s\S]*?<\/rt>/gi, '')
    .replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, '')
    .replace(/<rtc\b[^>]*>[\s\S]*?<\/rtc>/gi, '')
    .replace(/<\/?ruby\b[^>]*>/gi, '')
    .replace(/<\/?rb\b[^>]*>/gi, '');
}

/**
 * Sanitizes model-returned inline HTML so only safe inline formatting tags survive.
 */
export function sanitizeTranslatedInlineHtml(raw: string): string {
  if (!raw) return '';
  let text = stripRubyFurigana(raw).trim();
  text = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const ALLOWED_VOID = new Set(['br']);
  const ALLOWED_PAIRED = new Set(['em', 'strong', 'i', 'b', 'span']);

  const tokens: string[] = [];
  const tagRe = /<\/?([a-zA-Z0-9:-]+)(\s[^>]*)?\/?>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const full = match[0];
    const tagLower = match[1].toLowerCase();
    const isClosing = full.startsWith('</');
    const isSelfClosing = full.endsWith('/>');

    if (ALLOWED_VOID.has(tagLower)) {
      tokens.push('<br/>');
    } else if (ALLOWED_PAIRED.has(tagLower)) {
      if (isClosing) {
        tokens.push(`</${tagLower}>`);
      } else if (isSelfClosing) {
        tokens.push(`<${tagLower}/>`);
      } else {
        tokens.push(`<${tagLower}>`);
      }
    }
    lastIndex = tagRe.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }

  return tokens.join('').replace(/\s+\n/g, '\n').trim();
}

function parseAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function resolveZipRelativePath(baseFilePath: string, relativeHref: string): string {
  const cleanHref = decodeURIComponent(relativeHref.split('#')[0].split('?')[0]).trim();
  const baseDir = path.posix.dirname(baseFilePath);
  if (!baseDir || baseDir === '.') {
    return path.posix.normalize(cleanHref).replace(/^\/+/, '');
  }
  return path.posix.normalize(path.posix.join(baseDir, cleanHref)).replace(/^\/+/, '');
}

function getZipEntryCaseInsensitive(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const direct = zip.file(targetPath);
  if (direct) return direct;
  const lower = targetPath.toLowerCase();
  for (const name of Object.keys(zip.files)) {
    if (name.toLowerCase() === lower && !zip.files[name].dir) {
      return zip.files[name];
    }
  }
  return null;
}

function detectLanguageFromTextAndMeta(opfLang: string, sampleText: string): SupportedLanguage {
  const metaLower = opfLang.trim().toLowerCase();
  let jaScore = 0;
  let zhScore = 0;
  let urScore = 0;
  let hiScore = 0;

  for (const ch of sampleText) {
    const code = ch.codePointAt(0) || 0;
    if ((code >= 0x3040 && code <= 0x309f) || (code >= 0x30a0 && code <= 0x30ff)) {
      jaScore += 3;
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      zhScore += 1;
    } else if (code >= 0x0900 && code <= 0x097f) {
      hiScore += 3;
    } else if (code >= 0x0600 && code <= 0x06ff) {
      if ('ٹڈڑںےہھگچپژ'.includes(ch)) {
        urScore += 4;
      } else {
        urScore += 1;
      }
    }
  }

  if (jaScore >= 8) return 'Japanese';
  if (hiScore >= 12) return 'Hindi';
  if (urScore >= 12) return 'Urdu';
  if (zhScore >= 20 && jaScore === 0) return 'Chinese';

  if (metaLower.startsWith('ja')) return 'Japanese';
  if (metaLower.startsWith('ur')) return 'Urdu';
  if (metaLower.startsWith('hi')) return 'Hindi';
  if (metaLower.startsWith('zh')) return 'Chinese';
  if (metaLower.startsWith('de')) return 'German';
  if (metaLower.startsWith('fr')) return 'French';

  const lowerSample = ` ${sampleText.toLowerCase()} `;
  if (/[äöüß]/.test(lowerSample) || /\b(der|die|das|und|nicht|ein|eine|ich)\b/.test(lowerSample)) {
    const deHits = (lowerSample.match(/\b(der|die|das|und|nicht|ein|eine|ich|mit|ist)\b/g) || []).length;
    if (deHits >= 3) return 'German';
  }
  if (/[àâçéèêëîïôùûü]/.test(lowerSample) || /\b(le|la|les|des|est|une|dans|pour)\b/.test(lowerSample)) {
    const frHits = (lowerSample.match(/\b(le|la|les|des|est|une|dans|pour|avec|que)\b/g) || []).length;
    if (frHits >= 3) return 'French';
  }

  return 'English';
}

const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'li', 'figcaption', 'dt', 'dd']);

/**
 * Extracts translatable reading segments from chapter XHTML/HTML while building an exact
 * templateHtml preserving all images, SVG illustrations, wrappers, CSS, and head markup.
 */
function extractChapterSegments(html: string): { templateHtml: string; segments: EpubSegment[] } {
  const bodyOpenMatch = /<body\b[^>]*>/i.exec(html);
  const bodyCloseMatch = /<\/body>/i.exec(html);

  const prefix = bodyOpenMatch ? html.slice(0, bodyOpenMatch.index + bodyOpenMatch[0].length) : '';
  const suffix = bodyCloseMatch ? html.slice(bodyCloseMatch.index) : '';
  const bodyContent =
    bodyOpenMatch && bodyCloseMatch && bodyCloseMatch.index >= bodyOpenMatch.index + bodyOpenMatch[0].length
      ? html.slice(bodyOpenMatch.index + bodyOpenMatch[0].length, bodyCloseMatch.index)
      : html;

  const segments: EpubSegment[] = [];
  const outParts: string[] = [];

  const tagRe = /<\/?([a-zA-Z0-9:-]+)(?:\s[^>]*)?\/?>/g;
  let cursor = 0;
  let activeBlock: { tagName: string; startIdx: number; openEndIdx: number; openTag: string; depth: number } | null =
    null;

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(bodyContent)) !== null) {
    const fullTag = m[0];
    const tagLower = m[1].toLowerCase();
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>');

    if (!activeBlock) {
      if (!isClosing && !isSelfClosing && BLOCK_TAGS.has(tagLower)) {
        outParts.push(bodyContent.slice(cursor, m.index));
        activeBlock = {
          tagName: tagLower,
          startIdx: m.index,
          openEndIdx: tagRe.lastIndex,
          openTag: fullTag,
          depth: 1,
        };
      }
      continue;
    }

    if (tagLower === activeBlock.tagName && !isSelfClosing) {
      if (isClosing) {
        activeBlock.depth -= 1;
      } else {
        activeBlock.depth += 1;
      }
      if (activeBlock.depth === 0) {
        const innerHtmlRaw = bodyContent.slice(activeBlock.openEndIdx, m.index);
        const closeTag = fullTag;
        const cleanHtml = stripRubyFurigana(innerHtmlRaw).trim();
        const plain = stripTags(cleanHtml);
        const hasMediaOnly = /<(img|svg|image)\b/i.test(innerHtmlRaw) && plain.length < 2;

        if (plain.length > 0 && !hasMediaOnly) {
          const segIndex = segments.length;
          segments.push({
            id: `seg-${segIndex}`,
            index: segIndex,
            tagName: activeBlock.tagName,
            openTag: activeBlock.openTag,
            closeTag,
            sourceHtml: cleanHtml,
            plainText: plain,
            translatedHtml: null,
          });
          outParts.push(`%%SEG_${segIndex}%%`);
        } else {
          outParts.push(bodyContent.slice(activeBlock.startIdx, tagRe.lastIndex));
        }
        cursor = tagRe.lastIndex;
        activeBlock = null;
      }
    }
  }

  outParts.push(bodyContent.slice(cursor));
  return {
    templateHtml: `${prefix}${outParts.join('')}${suffix}`,
    segments,
  };
}

function parseNcxTitles(ncxXml: string, ncxZipPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const navPointRe = /<navPoint\b[^>]*>[\s\S]*?<navLabel\b[^>]*>\s*<text\b[^>]*>([\s\S]*?)<\/text>[\s\S]*?<content\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = navPointRe.exec(ncxXml)) !== null) {
    const label = decodeXmlEntities(m[1].replace(/<[^>]+>/g, '')).trim();
    const attrs = parseAttributes(m[2] || '');
    if (label && attrs.src) {
      const target = resolveZipRelativePath(ncxZipPath, attrs.src);
      if (!map.has(target)) {
        map.set(target, label);
      }
    }
  }
  return map;
}

function parseNavXhtmlTitles(navHtml: string, navZipPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(navHtml)) !== null) {
    const attrs = parseAttributes(m[1] || '');
    const label = stripTags(m[2] || '');
    if (label && attrs.href) {
      const target = resolveZipRelativePath(navZipPath, attrs.href);
      if (!map.has(target)) {
        map.set(target, label);
      }
    }
  }
  return map;
}

export async function parseEpubBuffer(buffer: Buffer): Promise<ParsedEpubPackage> {
  if (!buffer || buffer.length < 32) {
    throw new Error('Uploaded file is empty or too small to be a valid EPUB archive.');
  }
  if (buffer.length > MAX_EPUB_BYTES) {
    throw new Error('EPUB file exceeds the 50 MB maximum size limit.');
  }
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new Error('Invalid file format. Only valid .epub archives are supported.');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error('Unable to open EPUB archive. Please upload a valid non-corrupted .epub file.');
  }

  const containerFile = getZipEntryCaseInsensitive(zip, 'META-INF/container.xml');
  if (!containerFile) {
    throw new Error('Invalid EPUB package: META-INF/container.xml is missing.');
  }
  const containerXml = await containerFile.async('string');
  const rootfileMatch = /<rootfile\b([^>]*)\/?>/i.exec(containerXml);
  const rootAttrs = rootfileMatch ? parseAttributes(rootfileMatch[1]) : {};
  const opfPath = (rootAttrs['full-path'] || '').replace(/^\/+/, '');
  if (!opfPath) {
    throw new Error('Invalid EPUB package: root OPF path not declared in container.xml.');
  }

  const opfFile = getZipEntryCaseInsensitive(zip, opfPath);
  if (!opfFile) {
    throw new Error(`Invalid EPUB package: OPF file "${opfPath}" was not found.`);
  }
  const opfXml = await opfFile.async('string');

  // Metadata
  const titleMatch = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opfXml);
  const authorMatch = /<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/i.exec(opfXml);
  const langMatch = /<dc:language\b[^>]*>([\s\S]*?)<\/dc:language>/i.exec(opfXml);
  const title = (titleMatch ? stripTags(titleMatch[1]) : '') || 'Untitled Book';
  const author = (authorMatch ? stripTags(authorMatch[1]) : '') || 'Unknown Author';
  const opfLanguage = (langMatch ? stripTags(langMatch[1]) : '') || '';

  // Cover meta id
  let coverMetaId: string | null = null;
  const metaRe = /<meta\b([^>]*)\/?>/gi;
  let mm: RegExpExecArray | null;
  while ((mm = metaRe.exec(opfXml)) !== null) {
    const attrs = parseAttributes(mm[1] || '');
    if (attrs.name?.toLowerCase() === 'cover' && attrs.content) {
      coverMetaId = attrs.content;
      break;
    }
  }

  // Manifest items
  interface ManifestItem {
    id: string;
    href: string;
    zipPath: string;
    mediaType: string;
    properties: string;
  }
  const manifestById = new Map<string, ManifestItem>();
  const itemRe = /<item\b([^>]*)\/?>/gi;
  let im: RegExpExecArray | null;
  while ((im = itemRe.exec(opfXml)) !== null) {
    const attrs = parseAttributes(im[1] || '');
    if (!attrs.id || !attrs.href) continue;
    manifestById.set(attrs.id, {
      id: attrs.id,
      href: attrs.href,
      zipPath: resolveZipRelativePath(opfPath, attrs.href),
      mediaType: (attrs['media-type'] || '').toLowerCase(),
      properties: (attrs.properties || '').toLowerCase(),
    });
  }

  // Count assets from actual zip files
  let images = 0;
  let stylesheets = 0;
  let fonts = 0;
  let totalFiles = 0;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    totalFiles += 1;
    const lower = name.toLowerCase();
    if (/\.(jpe?g|png|gif|webp|svg)$/i.test(lower)) images += 1;
    else if (/\.css$/i.test(lower)) stylesheets += 1;
    else if (/\.(ttf|otf|woff2?|eot)$/i.test(lower)) fonts += 1;
  }

  // Locate cover image
  let coverItem: ManifestItem | undefined;
  for (const item of manifestById.values()) {
    if (item.properties.split(/\s+/).includes('cover-image')) {
      coverItem = item;
      break;
    }
  }
  if (!coverItem && coverMetaId) {
    const candidate = manifestById.get(coverMetaId);
    if (candidate && candidate.mediaType.startsWith('image/')) {
      coverItem = candidate;
    }
  }
  if (!coverItem) {
    for (const item of manifestById.values()) {
      if (
        item.mediaType.startsWith('image/') &&
        (item.id.toLowerCase().includes('cover') || item.href.toLowerCase().includes('cover'))
      ) {
        coverItem = item;
        break;
      }
    }
  }

  let coverData: Buffer | null = null;
  let coverMime: string | null = null;
  let coverZipPath: string | null = null;
  if (coverItem) {
    const coverEntry = getZipEntryCaseInsensitive(zip, coverItem.zipPath);
    if (coverEntry) {
      coverData = await coverEntry.async('nodebuffer');
      coverMime = coverItem.mediaType || 'image/jpeg';
      coverZipPath = coverItem.zipPath;
    }
  }

  // Gather TOC chapter titles from NCX & Nav
  const tocTitles = new Map<string, string>();
  for (const item of manifestById.values()) {
    if (item.mediaType === 'application/x-dtbncx+xml' || item.href.toLowerCase().endsWith('.ncx')) {
      const ncxEntry = getZipEntryCaseInsensitive(zip, item.zipPath);
      if (ncxEntry) {
        const parsed = parseNcxTitles(await ncxEntry.async('string'), item.zipPath);
        for (const [k, v] of parsed) tocTitles.set(k, v);
      }
    } else if (item.properties.split(/\s+/).includes('nav')) {
      const navEntry = getZipEntryCaseInsensitive(zip, item.zipPath);
      if (navEntry) {
        const parsed = parseNavXhtmlTitles(await navEntry.async('string'), item.zipPath);
        for (const [k, v] of parsed) if (!tocTitles.has(k)) tocTitles.set(k, v);
      }
    }
  }

  // Spine items
  const spineItemIds: string[] = [];
  const spineMatch = /<spine\b[^>]*>([\s\S]*?)<\/spine>/i.exec(opfXml);
  if (spineMatch) {
    const itemrefRe = /<itemref\b([^>]*)\/?>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = itemrefRe.exec(spineMatch[1])) !== null) {
      const attrs = parseAttributes(rm[1] || '');
      if (attrs.idref && attrs.linear !== 'no') {
        spineItemIds.push(attrs.idref);
      }
    }
  }

  const chapters: EpubChapter[] = [];
  const candidateItems: ManifestItem[] =
    spineItemIds.length > 0
      ? spineItemIds
          .map((id) => manifestById.get(id))
          .filter((it): it is ManifestItem => Boolean(it))
      : Array.from(manifestById.values()).filter((it) => it.mediaType.includes('html'));

  for (const item of candidateItems) {
    if (!item.mediaType.includes('html') && !/\.(xhtml|html|htm)$/i.test(item.zipPath)) {
      continue;
    }
    const entry = getZipEntryCaseInsensitive(zip, item.zipPath);
    if (!entry) continue;
    const rawHtml = await entry.async('string');
    const { templateHtml, segments } = extractChapterSegments(rawHtml);

    // Skip pure navigation page if spine contains real chapters
    if (item.properties.split(/\s+/).includes('nav') && candidateItems.length > 1 && segments.length < 3) {
      continue;
    }

    const headingSeg = segments.find((s) => /^h[1-3]$/.test(s.tagName));
    const titleTagMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
    const titleFromTag = titleTagMatch ? stripTags(titleTagMatch[1]) : '';
    const tocTitle = tocTitles.get(item.zipPath);
    const derivedTitle =
      tocTitle ||
      headingSeg?.plainText ||
      (titleFromTag && titleFromTag.toLowerCase() !== title.toLowerCase() ? titleFromTag : '') ||
      `Chapter ${chapters.length + 1}`;

    chapters.push({
      index: chapters.length,
      id: item.id,
      href: item.href,
      zipPath: item.zipPath,
      title: derivedTitle.slice(0, 140),
      templateHtml,
      segments,
      status: segments.length === 0 ? 'done' : 'pending',
      translatedCount: 0,
    });
  }

  if (chapters.length === 0) {
    throw new Error('This EPUB does not contain any readable XHTML/HTML spine chapters.');
  }

  const sampleText = chapters
    .slice(0, 3)
    .flatMap((c) => c.segments.slice(0, 20).map((s) => s.plainText))
    .join(' ')
    .slice(0, 6000);

  const detectedLanguage = detectLanguageFromTextAndMeta(opfLanguage, sampleText);

  return {
    title,
    author,
    opfLanguage,
    detectedLanguage,
    opfPath,
    coverZipPath,
    coverMime,
    coverData,
    assetCounts: {
      images,
      stylesheets,
      fonts,
      htmlChapters: chapters.length,
      totalFiles,
    },
    chapters,
  };
}

function addLangDirToOpenTag(openTag: string, bcp47: string, dir: 'rtl' | 'ltr', extraClass?: string): string {
  let tag = openTag.replace(/\s+(lang|xml:lang|dir)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  if (extraClass) {
    const classMatch = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (classMatch) {
      const existing = classMatch[1] ?? classMatch[2] ?? '';
      tag = tag.replace(classMatch[0], ` class="${escapeXml(`${existing} ${extraClass}`.trim())}"`);
    } else {
      tag = tag.replace(/>$/, ` class="${escapeXml(extraClass)}">`);
    }
  }
  return tag.replace(/>$/, ` lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`);
}

function injectDocumentAttributesAndStyle(
  html: string,
  bcp47: string,
  dir: 'rtl' | 'ltr',
  mode: 'bilingual' | 'only'
): string {
  const rtlRule =
    dir === 'rtl'
      ? '.p2p-bilingual-tr, [dir="rtl"] { direction: rtl; unicode-bidi: plaintext; text-align: right; line-height: 1.9; }'
      : '.p2p-bilingual-tr { direction: ltr; line-height: 1.65; }';

  const styleBlock =
    mode === 'bilingual'
      ? `<style type="text/css">.p2p-bilingual-tr{margin-top:0.35em;margin-bottom:0.95em;padding-left:0.65em;border-left:2px solid #00A884;opacity:0.95;}${
          dir === 'rtl'
            ? '.p2p-bilingual-tr{padding-left:0;padding-right:0.65em;border-left:none;border-right:2px solid #00A884;}'
            : ''
        }${rtlRule}</style>`
      : `<style type="text/css">${rtlRule}</style>`;

  let out = html.replace(/<html\b([^>]*)>/i, (_full, attrs: string) => {
    const cleaned = String(attrs || '')
      .replace(/\s+(lang|xml:lang|dir)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .trim();
    const prefix = cleaned ? ` ${cleaned}` : '';
    return mode === 'only'
      ? `<html${prefix} lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`
      : `<html${prefix} lang="${bcp47}" xml:lang="${bcp47}">`;
  });

  if (mode === 'only' && dir === 'rtl') {
    out = out.replace(/<body\b([^>]*)>/i, (_full, attrs: string) => {
      const cleaned = String(attrs || '').replace(/\s+dir\s*=\s*(?:"[^"]*"|'[^']*')/gi, '').trim();
      return `<body${cleaned ? ` ${cleaned}` : ''} dir="rtl">`;
    });
  }

  if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `${styleBlock}</head>`);
  } else {
    out = `${styleBlock}${out}`;
  }
  return out;
}

function updateOpfMetadata(
  opfXml: string,
  targetLanguage: SupportedLanguage,
  translatedTitle: string | undefined,
  mode: 'bilingual' | 'only'
): string {
  const bcp47 = getBcp47Code(targetLanguage);
  let out = opfXml;

  if (/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/i.test(out)) {
    out = out.replace(/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>/i, `<dc:language>${bcp47}</dc:language>`);
  } else if (/<\/metadata>/i.test(out)) {
    out = out.replace(/<\/metadata>/i, `  <dc:language>${bcp47}</dc:language>\n  </metadata>`);
  }

  if (translatedTitle && translatedTitle.trim()) {
    out = out.replace(/<dc:title\b([^>]*)>([\s\S]*?)<\/dc:title>/i, (_m, attrs: string, orig: string) => {
      const cleanOrig = orig.trim();
      const nextTitle =
        mode === 'bilingual' && cleanOrig && cleanOrig !== translatedTitle.trim()
          ? `${cleanOrig} — ${translatedTitle.trim()}`
          : translatedTitle.trim();
      return `<dc:title${attrs}>${escapeXml(nextTitle)}</dc:title>`;
    });
  }

  return out;
}

export async function exportTranslatedEpub(params: {
  originalBuffer: Buffer;
  opfPath: string;
  targetLanguage: SupportedLanguage;
  mode: 'bilingual' | 'only';
  chapters: EpubChapter[];
  translatedTitle?: string;
}): Promise<Buffer> {
  const origZip = await JSZip.loadAsync(params.originalBuffer);
  const outZip = new JSZip();

  // Critical EPUB spec: mimetype MUST be first entry, stored uncompressed (STORE)
  outZip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  const bcp47 = getBcp47Code(params.targetLanguage);
  const dir: 'rtl' | 'ltr' = isRtlLanguage(params.targetLanguage) ? 'rtl' : 'ltr';

  const chapterByZipPath = new Map<string, EpubChapter>();
  for (const ch of params.chapters) {
    chapterByZipPath.set(ch.zipPath.toLowerCase(), ch);
  }

  const entryNames = Object.keys(origZip.files);
  for (const entryName of entryNames) {
    const entry = origZip.files[entryName];
    if (entry.dir) continue;
    if (entryName.toLowerCase() === 'mimetype') continue;

    if (entryName.toLowerCase() === params.opfPath.toLowerCase()) {
      const origOpf = await entry.async('string');
      const nextOpf = updateOpfMetadata(origOpf, params.targetLanguage, params.translatedTitle, params.mode);
      outZip.file(entryName, nextOpf, { compression: 'DEFLATE' });
      continue;
    }

    const chapter = chapterByZipPath.get(entryName.toLowerCase());
    if (chapter) {
      let rendered = chapter.templateHtml;
      for (const seg of chapter.segments) {
        const token = `%%SEG_${seg.index}%%`;
        const trHtml = seg.translatedHtml ? sanitizeTranslatedInlineHtml(seg.translatedHtml) : '';
        let replacement: string;

        if (params.mode === 'bilingual') {
          const origBlock = `${seg.openTag}${seg.sourceHtml}${seg.closeTag}`;
          if (trHtml) {
            const trTag = seg.tagName.startsWith('h') ? seg.tagName : 'p';
            const trOpen = `<${trTag} class="p2p-bilingual-tr" lang="${bcp47}" xml:lang="${bcp47}" dir="${dir}">`;
            replacement = `${origBlock}\n${trOpen}${trHtml}</${trTag}>`;
          } else {
            replacement = origBlock;
          }
        } else {
          const inner = trHtml || seg.sourceHtml;
          const nextOpen = addLangDirToOpenTag(seg.openTag, bcp47, dir);
          replacement = `${nextOpen}${inner}${seg.closeTag}`;
        }

        rendered = rendered.replace(token, replacement);
      }

      rendered = injectDocumentAttributesAndStyle(rendered, bcp47, dir, params.mode);
      outZip.file(entryName, rendered, { compression: 'DEFLATE' });
      continue;
    }

    const rawBytes = await entry.async('nodebuffer');
    outZip.file(entryName, rawBytes, { compression: 'DEFLATE' });
  }

  return outZip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

/**
 * Generates an authentic multi-chapter Japanese Light Novel sample EPUB for instant studio testing.
 */
export async function buildSampleJapaneseNovelEpub(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  const coverSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 880" width="600" height="880">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="55%" stop-color="#134e4a"/>
      <stop offset="100%" stop-color="#065f46"/>
    </linearGradient>
  </defs>
  <rect width="600" height="880" fill="url(#bg)"/>
  <circle cx="460" cy="180" r="95" fill="#fef3c7" opacity="0.88"/>
  <rect x="44" y="44" width="512" height="792" rx="18" fill="none" stroke="#34d399" stroke-opacity="0.35" stroke-width="2"/>
  <text x="64" y="420" fill="#ecfdf5" font-size="44" font-family="serif" font-weight="bold">星降る図書館の約束</text>
  <text x="64" y="476" fill="#a7f3d0" font-size="22" font-family="sans-serif">Promise of the Starfall Library</text>
  <text x="64" y="760" fill="#d1fae5" font-size="20" font-family="sans-serif">Kanzaki Haruka · Sample Light Novel</text>
</svg>`;

  zip.file('OEBPS/images/cover.svg', coverSvg);

  zip.file(
    'OEBPS/styles/book.css',
    `body { font-family: "Hiragino Mincho ProN", serif; line-height: 1.8; margin: 5%; color: #1e293b; }
h1 { font-size: 1.45em; border-bottom: 1px solid #cbd5e1; padding-bottom: 0.35em; margin-bottom: 1em; }
p { margin: 0.7em 0; text-indent: 1em; }`
  );

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja">
<head>
  <meta charset="UTF-8"/>
  <title>第一章：放課後の時計塔</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第一章：放課後の時計塔</h1>
  <p><ruby>秋<rt>あき</rt></ruby>の夕暮れ、古い時計塔の窓から差し込む光の中で、<strong>凛さん</strong>は静かに古い手帳を開いた。</p>
  <p>「待ったかい、<em>春樹くん</em>？ 先生から預かった鍵、ようやく見つかったの。」</p>
  <p>階段を駆け上がってきた<strong>高木先輩</strong>は、息を整えながら微笑んだ。「いや、今来たところだ。それに、<em>美咲ちゃん</em>もあとで合流するらしい。」</p>
  <p>「本当ですか、先輩！ これで<ruby>星見<rt>ほしみ</rt></ruby>の<ruby>魔法<rt>まほう</rt></ruby>の記録が全部そろいますね。」</p>
</body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja">
<head>
  <meta charset="UTF-8"/>
  <title>第二章：銀の栞と図書館長</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第二章：銀の栞と図書館長</h1>
  <p>地下書庫の奥では、白髪の<strong>黒川先生</strong>がランプを手に待っていた。</p>
  <p>「よく来てくれたね、諸君。<strong>東雲様</strong>が残された銀の栞は、真実を読む者にしか反応しない。」</p>
  <p>凛さんは深呼吸し、机の上の古い革表紙にそっと指先を触れた。すると、ページの隅から淡い碧色の光がふわりと立ち昇った。</p>
  <p>「すごい……！ 先生、文字が浮かび上がっています！」と美咲ちゃんは目を輝かせた。</p>
</body>
</html>`;

  const ch3 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja">
<head>
  <meta charset="UTF-8"/>
  <title>第三章：夜空への約束</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1>第三章：夜空への約束</h1>
  <p>時計塔の屋根に出ると、澄みきった夜空に無数の星が瞬いていた。</p>
  <p>「春樹くん、来年この町を離れても、私たちの約束は忘れないでね。」凛さんは少しだけ寂しそうに笑った。</p>
  <p>「当たり前だよ、凛さん。高木先輩や美咲ちゃんとも、また必ずここで会おう。」</p>
  <p>夜風が四人の声を遠くへ運び、図書館の鐘が静かに零時を告げた。</p>
</body>
</html>`;

  zip.file('OEBPS/text/chapter1.xhtml', ch1);
  zip.file('OEBPS/text/chapter2.xhtml', ch2);
  zip.file('OEBPS/text/chapter3.xhtml', ch3);

  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="ja" lang="ja">
<head><meta charset="UTF-8"/><title>目次</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目次</h1>
    <ol>
      <li><a href="text/chapter1.xhtml">第一章：放課後の時計塔</a></li>
      <li><a href="text/chapter2.xhtml">第二章：銀の栞と図書館長</a></li>
      <li><a href="text/chapter3.xhtml">第三章：夜空への約束</a></li>
    </ol>
  </nav>
</body>
</html>`
  );

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:sample-starfall-library"/></head>
  <docTitle><text>星降る図書館の約束</text></docTitle>
  <navMap>
    <navPoint id="np1" playOrder="1"><navLabel><text>第一章：放課後の時計塔</text></navLabel><content src="text/chapter1.xhtml"/></navPoint>
    <navPoint id="np2" playOrder="2"><navLabel><text>第二章：銀の栞と図書館長</text></navLabel><content src="text/chapter2.xhtml"/></navPoint>
    <navPoint id="np3" playOrder="3"><navLabel><text>第三章：夜空への約束</text></navLabel><content src="text/chapter3.xhtml"/></navPoint>
  </navMap>
</ncx>`
  );

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/opf/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:sample-starfall-library</dc:identifier>
    <dc:title>星降る図書館の約束</dc:title>
    <dc:creator>Kanzaki Haruka</dc:creator>
    <dc:language>ja</dc:language>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="cover-img" href="images/cover.svg" media-type="image/svg+xml" properties="cover-image"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="text/chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="text/chapter3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ch3"/>
  </spine>
</package>`
  );

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
