import React, { useState } from 'react';
import { EXCLUSIVE_SHORTCODE_REGEX, useExclusiveEmojis } from '../lib/exclusiveEmojis.ts';

type InlineEmojiSize = 'sm' | 'msg' | 'picker';

const SIZE_CLASSES: Record<InlineEmojiSize, string> = {
  sm: 'w-[18px] h-[18px]',
  msg: 'w-[22px] h-[22px]',
  picker: 'w-6 h-6',
};

interface ExclusiveEmojiImgProps {
  shortcode: string;
  size?: InlineEmojiSize;
  className?: string;
}

export function ExclusiveEmojiImg({
  shortcode,
  size = 'msg',
  className = '',
}: ExclusiveEmojiImgProps) {
  const { byShortcode } = useExclusiveEmojis();
  const [imgFailed, setImgFailed] = useState(false);
  const emoji = byShortcode.get(shortcode);

  if (!emoji || imgFailed) {
    return <span className="font-mono text-[0.88em] opacity-85">{shortcode}</span>;
  }

  return (
    <img
      src={emoji.imageUrl}
      alt={emoji.shortcode}
      title={`${emoji.name}${emoji.isBeta ? ' (Beta)' : ''}`}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setImgFailed(true)}
      className={`inline-block align-[-0.24em] object-contain mx-[1px] select-text ${SIZE_CLASSES[size]} ${className}`}
    />
  );
}

type ParsedSegment =
  | { type: 'text'; value: string }
  | { type: 'link'; href: string; label: string; isLabeled: boolean };

const COMBINED_LINK_REGEX =
  /\[([^\]\r\n]+)\]\(((?:https?:\/\/|\/api\/translate\/jobs\/)[^\s<>"')]+)\)|(https?:\/\/[^\s<>"']+\/api\/translate\/jobs\/[^\s<>"']+)\s+\(([^)\r\n]{1,240})\)|(https?:\/\/[^\s<>"']+)/gi;

export function validateSafeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/translate/jobs/')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function parseLinkSegments(segment: string): ParsedSegment[] {
  if (!segment || (!/https?:\/\//i.test(segment) && !segment.includes('/api/translate/jobs/'))) {
    return [{ type: 'text', value: segment }];
  }

  const results: ParsedSegment[] = [];
  const regex = new RegExp(COMBINED_LINK_REGEX.source, 'gi');
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(segment)) !== null) {
    if (match.index > cursor) {
      results.push({ type: 'text', value: segment.slice(cursor, match.index) });
    }

    if (match[1] && match[2]) {
      // Markdown link: [Title](url)
      const safeHref = validateSafeLinkUrl(match[2]);
      if (safeHref) {
        results.push({
          type: 'link',
          href: safeHref,
          label: match[1].trim() || safeHref,
          isLabeled: true,
        });
      } else {
        results.push({ type: 'text', value: match[0] });
      }
    } else if (match[3] && match[4]) {
      // Legacy translated book format: https://.../api/translate/jobs/... (Book Title)
      const safeHref = validateSafeLinkUrl(match[3]);
      const cleanTitle = match[4].replace(/🔗/g, '').trim();
      if (safeHref && cleanTitle) {
        results.push({
          type: 'link',
          href: safeHref,
          label: `${cleanTitle} 🔗`,
          isLabeled: true,
        });
      } else {
        results.push({ type: 'text', value: match[0] });
      }
    } else if (match[5]) {
      // Bare URL
      const rawUrl = match[5];
      const trimmed = rawUrl.replace(/[),.;:!?]+$/, '');
      const trailing = rawUrl.slice(trimmed.length);
      const safeHref = validateSafeLinkUrl(trimmed);
      if (safeHref) {
        results.push({
          type: 'link',
          href: safeHref,
          label: trimmed,
          isLabeled: false,
        });
        if (trailing) {
          results.push({ type: 'text', value: trailing });
        }
      } else {
        results.push({ type: 'text', value: match[0] });
      }
    }

    cursor = regex.lastIndex;
  }

  if (cursor < segment.length) {
    results.push({ type: 'text', value: segment.slice(cursor) });
  }

  return results;
}

export function formatLinkDisplayText(text: string): string {
  if (!text) return '';
  return parseLinkSegments(text)
    .map((part) => (part.type === 'link' ? part.label : part.value))
    .join('');
}

function renderHighlightedWords(
  segment: string,
  query: string | undefined,
  keyPrefix: string
): React.ReactNode {
  const clean = query?.trim();
  if (!clean) return segment;

  const lower = segment.toLowerCase();
  const qLower = clean.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let keyIdx = 0;

  while (cursor < segment.length) {
    const matchIdx = lower.indexOf(qLower, cursor);
    if (matchIdx < 0) {
      parts.push(segment.slice(cursor));
      break;
    }
    if (matchIdx > cursor) {
      parts.push(segment.slice(cursor, matchIdx));
    }
    parts.push(
      <mark
        key={`${keyPrefix}-hl-${keyIdx++}`}
        className="rounded px-0.5 bg-amber-300/80 dark:bg-amber-400/35 text-slate-950 dark:text-amber-100"
      >
        {segment.slice(matchIdx, matchIdx + clean.length)}
      </mark>
    );
    cursor = matchIdx + clean.length;
  }

  return parts;
}

function renderPlainHighlightedSegment(
  segment: string,
  query: string | undefined,
  keyPrefix: string,
  plainLinks = false
): React.ReactNode {
  const parsed = parseLinkSegments(segment);
  if (parsed.length === 1 && parsed[0].type === 'text') {
    return renderHighlightedWords(segment, query, keyPrefix);
  }

  return parsed.map((part, idx) => {
    if (part.type === 'link') {
      if (plainLinks) {
        return (
          <span
            key={`${keyPrefix}-plink-${idx}`}
            className={part.isLabeled ? 'text-[#0B7A43] dark:text-[#4ADE80] font-medium' : undefined}
          >
            {renderHighlightedWords(part.label, query, `${keyPrefix}-u-${idx}`)}
          </span>
        );
      }
      return (
        <a
          key={`${keyPrefix}-url-${idx}`}
          href={part.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className={`underline decoration-[#1DA855]/60 dark:decoration-[#25D366]/70 text-[#0B7A43] dark:text-[#4ADE80] font-medium hover:opacity-80 ${
            part.isLabeled ? 'break-words' : 'break-all'
          }`}
        >
          {renderHighlightedWords(part.label, query, `${keyPrefix}-u-${idx}`)}
        </a>
      );
    }
    return (
      <React.Fragment key={`${keyPrefix}-t-${idx}`}>
        {renderHighlightedWords(part.value, query, `${keyPrefix}-t-${idx}`)}
      </React.Fragment>
    );
  });
}

interface RichEmojiTextProps {
  text: string;
  highlightQuery?: string;
  size?: InlineEmojiSize;
  plainLinks?: boolean;
}

export function RichEmojiText({
  text,
  highlightQuery,
  size = 'msg',
  plainLinks = false,
}: RichEmojiTextProps) {
  const { byShortcode } = useExclusiveEmojis();

  if (!text) return null;

  if (!text.includes(':p2p_')) {
    return <>{renderPlainHighlightedSegment(text, highlightQuery, 'txt', plainLinks)}</>;
  }

  const tokens = text.split(EXCLUSIVE_SHORTCODE_REGEX);
  const cleanQuery = highlightQuery?.trim().toLowerCase() || '';

  return (
    <>
      {tokens.map((part, idx) => {
        if (!part) return null;
        if (part.startsWith(':p2p_') && part.endsWith(':') && byShortcode.has(part)) {
          const meta = byShortcode.get(part)!;
          const queryMatch =
            Boolean(cleanQuery) &&
            (meta.name.toLowerCase().includes(cleanQuery) ||
              meta.shortcode.toLowerCase().includes(cleanQuery));
          const imgEl = <ExclusiveEmojiImg key={`ex-${idx}`} shortcode={part} size={size} />;
          if (queryMatch) {
            return (
              <mark
                key={`ex-hl-${idx}`}
                className="inline-flex items-center rounded px-0.5 bg-amber-300/80 dark:bg-amber-400/35 align-baseline"
              >
                {imgEl}
              </mark>
            );
          }
          return imgEl;
        }
        return (
          <React.Fragment key={`seg-${idx}`}>
            {renderPlainHighlightedSegment(part, highlightQuery, `seg-${idx}`, plainLinks)}
          </React.Fragment>
        );
      })}
    </>
  );
}
