import React, { useEffect, useMemo, useState } from 'react';
import { Search, Sparkles, X } from 'lucide-react';
import { fetchExclusiveCatalog, useExclusiveEmojis } from '../lib/exclusiveEmojis.ts';

interface StandardEmojiEntry {
  char: string;
  name: string;
  keywords: string;
}

const STANDARD_EMOJI_GROUPS: { label: string; emojis: StandardEmojiEntry[] }[] = [
  {
    label: 'Smileys',
    emojis: [
      { char: '😀', name: 'Grinning', keywords: 'smile happy face' },
      { char: '😄', name: 'Smile', keywords: 'happy grin joy' },
      { char: '😁', name: 'Beaming', keywords: 'teeth grin happy' },
      { char: '😊', name: 'Blush', keywords: 'warm smile cute' },
      { char: '🙂', name: 'Slight Smile', keywords: 'ok calm' },
      { char: '😉', name: 'Wink', keywords: 'flirt playful' },
      { char: '😍', name: 'Heart Eyes', keywords: 'love crush' },
      { char: '🥰', name: 'Smiling Hearts', keywords: 'love adore' },
      { char: '😘', name: 'Kiss', keywords: 'love muah' },
      { char: '😎', name: 'Sunglasses', keywords: 'cool chill' },
      { char: '🤔', name: 'Thinking', keywords: 'hmm wonder' },
      { char: '🤨', name: 'Raised Eyebrow', keywords: 'suspicious doubt' },
      { char: '😐', name: 'Neutral', keywords: 'meh blank' },
      { char: '😴', name: 'Sleeping', keywords: 'tired zzz' },
      { char: '🥳', name: 'Party', keywords: 'celebrate birthday' },
      { char: '🤩', name: 'Star Struck', keywords: 'wow amazed' },
      { char: '😅', name: 'Sweat Smile', keywords: 'nervous phew' },
      { char: '😂', name: 'Joy', keywords: 'laugh lol haha' },
      { char: '🥹', name: 'Holding Tears', keywords: 'touched emotional' },
      { char: '😭', name: 'Cry', keywords: 'sob sad tears' },
      { char: '😮', name: 'Surprised', keywords: 'wow shock' },
      { char: '😱', name: 'Scream', keywords: 'omg scared' },
      { char: '🤯', name: 'Mind Blown', keywords: 'shocked wow' },
      { char: '🙏', name: 'Folded Hands', keywords: 'please thanks pray' },
    ],
  },
  {
    label: 'Gestures',
    emojis: [
      { char: '👍', name: 'Thumbs Up', keywords: 'yes ok good like' },
      { char: '👎', name: 'Thumbs Down', keywords: 'no dislike' },
      { char: '👏', name: 'Clap', keywords: 'bravo applause' },
      { char: '🙌', name: 'Raised Hands', keywords: 'hooray celebrate' },
      { char: '🤝', name: 'Handshake', keywords: 'deal agree' },
      { char: '✌️', name: 'Peace', keywords: 'victory two' },
      { char: '🤞', name: 'Crossed Fingers', keywords: 'luck hope' },
      { char: '👌', name: 'OK Hand', keywords: 'perfect nice' },
      { char: '💪', name: 'Muscle', keywords: 'strong flex' },
      { char: '👋', name: 'Wave', keywords: 'hello hi bye' },
      { char: '🫶', name: 'Heart Hands', keywords: 'love care' },
      { char: '❤️', name: 'Red Heart', keywords: 'love like' },
      { char: '💚', name: 'Green Heart', keywords: 'love p2p emerald' },
      { char: '💙', name: 'Blue Heart', keywords: 'love trust' },
      { char: '✨', name: 'Sparkles', keywords: 'shine magic new' },
      { char: '🔥', name: 'Fire', keywords: 'lit hot awesome' },
      { char: '🎉', name: 'Party Popper', keywords: 'congrats celebrate' },
      { char: '✅', name: 'Check Mark', keywords: 'done verified ok' },
    ],
  },
  {
    label: 'Work & Tech',
    emojis: [
      { char: '🔒', name: 'Lock', keywords: 'secure encrypted e2ee' },
      { char: '🔐', name: 'Locked Key', keywords: 'privacy security' },
      { char: '🔑', name: 'Key', keywords: 'access secret' },
      { char: '📄', name: 'Document', keywords: 'file page epub' },
      { char: '📎', name: 'Paperclip', keywords: 'attach file' },
      { char: '📁', name: 'Folder', keywords: 'directory files' },
      { char: '💻', name: 'Laptop', keywords: 'computer dev code' },
      { char: '📱', name: 'Phone', keywords: 'mobile app' },
      { char: '🚀', name: 'Rocket', keywords: 'launch fast ship' },
      { char: '⚡', name: 'Lightning', keywords: 'fast instant zap' },
      { char: '📌', name: 'Pin', keywords: 'pinned note' },
      { char: '🕒', name: 'Clock', keywords: 'time timer' },
      { char: '📅', name: 'Calendar', keywords: 'date schedule' },
      { char: '💬', name: 'Speech Bubble', keywords: 'chat message' },
      { char: '🛡️', name: 'Shield', keywords: 'protect safety' },
      { char: '🌐', name: 'Globe', keywords: 'web internet' },
    ],
  },
];

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

export function EmojiPicker({ onSelect, onClose }: EmojiPickerProps) {
  const { emojis: exclusiveEmojis } = useExclusiveEmojis();
  const [activeCollection, setActiveCollection] = useState<'exclusives' | 'standard'>('exclusives');
  const [exclusiveCategory, setExclusiveCategory] = useState<string>('All');
  const [standardGroupIdx, setStandardGroupIdx] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    void fetchExclusiveCatalog();
  }, []);

  const exclusiveCategories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = ['All'];
    for (const item of exclusiveEmojis) {
      if (item.category && !seen.has(item.category)) {
        seen.add(item.category);
        list.push(item.category);
      }
    }
    return list;
  }, [exclusiveEmojis]);

  const cleanSearch = searchQuery.trim().toLowerCase();

  const filteredExclusives = useMemo(() => {
    return exclusiveEmojis.filter((item) => {
      if (!cleanSearch && exclusiveCategory !== 'All' && item.category !== exclusiveCategory) {
        return false;
      }
      if (!cleanSearch) return true;
      const hay = `${item.name} ${item.shortcode} ${item.category} ${item.keywords.join(' ')}`.toLowerCase();
      return hay.includes(cleanSearch);
    });
  }, [cleanSearch, exclusiveCategory, exclusiveEmojis]);

  const filteredStandard = useMemo(() => {
    if (!cleanSearch) {
      return STANDARD_EMOJI_GROUPS[standardGroupIdx]?.emojis || [];
    }
    return STANDARD_EMOJI_GROUPS.flatMap((g) => g.emojis).filter((entry) => {
      const hay = `${entry.name} ${entry.keywords} ${entry.char}`.toLowerCase();
      return hay.includes(cleanSearch);
    });
  }, [cleanSearch, standardGroupIdx]);

  return (
    <div className="w-[min(21rem,calc(100vw-1.5rem))] sm:w-80 rounded-2xl bg-white dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden">
      {/* TOP TAB STRIP: P2P Exclusives placed at the very TOP above Standard Emojis */}
      <div className="flex items-center justify-between px-2.5 pt-2 pb-1.5 border-b border-slate-100 dark:border-slate-700/80 bg-slate-50/80 dark:bg-[#182229]">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={() => setActiveCollection('exclusives')}
            className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              activeCollection === 'exclusives'
                ? 'bg-[#00A884] text-white shadow-2xs'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/70'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>P2P Exclusives</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveCollection('standard')}
            className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
              activeCollection === 'standard'
                ? 'bg-slate-900 dark:bg-slate-700 text-white shadow-2xs'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/70'
            }`}
          >
            Standard
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close emoji picker"
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* SEARCH INPUT */}
      <div className="px-2.5 pt-2">
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              activeCollection === 'exclusives'
                ? 'Search Telegram, Bitcoin, Hyouka...'
                : 'Search emojis...'
            }
            className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-slate-100/90 dark:bg-[#111B21] border border-slate-200/80 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#00A884]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear emoji search"
              className="absolute right-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* CATEGORY FILTER BAR */}
      {!cleanSearch && (
        <div className="px-2.5 pt-2 flex items-center gap-1 overflow-x-auto p2p-scroll">
          {activeCollection === 'exclusives'
            ? exclusiveCategories.map((cat) => {
                const isBetaCat = cat.toLowerCase().includes('anime');
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setExclusiveCategory(cat)}
                    className={`px-2 py-1 text-[11px] font-medium rounded-md whitespace-nowrap transition-colors ${
                      exclusiveCategory === cat
                        ? 'bg-[#00A884]/15 text-[#008069] dark:text-emerald-300 font-semibold'
                        : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/70'
                    }`}
                  >
                    {cat}
                    {isBetaCat ? ' (Beta)' : ''}
                  </button>
                );
              })
            : STANDARD_EMOJI_GROUPS.map((g, idx) => (
                <button
                  key={g.label}
                  type="button"
                  onClick={() => setStandardGroupIdx(idx)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-md whitespace-nowrap transition-colors ${
                    standardGroupIdx === idx
                      ? 'bg-[#00A884]/15 text-[#008069] dark:text-emerald-300 font-semibold'
                      : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700/70'
                  }`}
                >
                  {g.label}
                </button>
              ))}
        </div>
      )}

      {/* EMOJI GRID */}
      <div className="p-2.5 max-h-56 overflow-y-auto p2p-scroll">
        {cleanSearch ? (
          <div className="space-y-3">
            {filteredExclusives.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 px-1">
                  P2P Exclusives ({filteredExclusives.length})
                </p>
                <div className="grid grid-cols-7 gap-1">
                  {filteredExclusives.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      title={`${item.name}${item.isBeta ? ' (Beta)' : ''} · ${item.shortcode}`}
                      onClick={() => onSelect(item.shortcode)}
                      className="h-10 w-10 flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 transition-transform active:scale-95"
                    >
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        loading="lazy"
                        decoding="async"
                        className="w-6 h-6 object-contain pointer-events-none"
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {filteredStandard.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 px-1">
                  Standard ({filteredStandard.length})
                </p>
                <div className="grid grid-cols-7 gap-1">
                  {filteredStandard.map((em) => (
                    <button
                      key={em.char}
                      type="button"
                      title={em.name}
                      onClick={() => onSelect(em.char)}
                      className="h-10 w-10 flex items-center justify-center text-xl rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 transition-transform active:scale-95"
                    >
                      {em.char}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {filteredExclusives.length === 0 && filteredStandard.length === 0 && (
              <p className="text-xs text-slate-400 text-center py-6">
                No matching emojis found.
              </p>
            )}
          </div>
        ) : activeCollection === 'exclusives' ? (
          filteredExclusives.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-6">
              Loading P2P Exclusives...
            </p>
          ) : (
            <div className="grid grid-cols-7 gap-1">
              {filteredExclusives.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  title={`${item.name}${item.isBeta ? ' (Beta)' : ''} · ${item.shortcode}`}
                  onClick={() => onSelect(item.shortcode)}
                  className="h-10 w-10 flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 transition-transform active:scale-95"
                >
                  <img
                    src={item.imageUrl}
                    alt={item.name}
                    loading="lazy"
                    decoding="async"
                    className="w-6 h-6 object-contain pointer-events-none"
                  />
                </button>
              ))}
            </div>
          )
        ) : (
          <div className="grid grid-cols-7 gap-1">
            {filteredStandard.map((em) => (
              <button
                key={em.char}
                type="button"
                title={em.name}
                onClick={() => onSelect(em.char)}
                className="h-10 w-10 flex items-center justify-center text-xl rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 transition-transform active:scale-95"
              >
                {em.char}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
