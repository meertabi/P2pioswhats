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

function renderPlainHighlightedSegment(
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

interface RichEmojiTextProps {
  text: string;
  highlightQuery?: string;
  size?: InlineEmojiSize;
}

export function RichEmojiText({
  text,
  highlightQuery,
  size = 'msg',
}: RichEmojiTextProps) {
  const { byShortcode } = useExclusiveEmojis();

  if (!text) return null;

  if (!text.includes(':p2p_')) {
    return <>{renderPlainHighlightedSegment(text, highlightQuery, 'txt')}</>;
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
            {renderPlainHighlightedSegment(part, highlightQuery, `seg-${idx}`)}
          </React.Fragment>
        );
      })}
    </>
  );
}
