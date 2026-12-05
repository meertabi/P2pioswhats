import { useEffect, useState } from 'react';
import type { ExclusiveEmojiItem } from '../types/index.ts';

export const EXCLUSIVE_SHORTCODE_REGEX = /(:p2p_[a-z0-9_]{2,32}:)/g;
export const EXCLUSIVE_SHORTCODE_EXACT = /^:p2p_[a-z0-9_]{2,32}:$/;

const CATALOG_STORAGE_KEY = 'p2p_exclusives_catalog_v1';

let catalogItems: ExclusiveEmojiItem[] = [];
let catalogByShortcode = new Map<string, ExclusiveEmojiItem>();
let catalogLoaded = false;
let inFlightFetch: Promise<ExclusiveEmojiItem[]> | null = null;
const listeners = new Set<() => void>();
const warmedUrls = new Set<string>();

function loadInitialFromStorage(): void {
  if (typeof window === 'undefined' || catalogItems.length > 0) return;
  try {
    const raw = window.localStorage.getItem(CATALOG_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      applyCatalog(parsed as ExclusiveEmojiItem[], false);
    }
  } catch {
    // Ignore corrupt localStorage cache
  }
}

function warmImageAssets(items: ExclusiveEmojiItem[]): void {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return;
  for (const item of items) {
    if (!item.imageUrl || warmedUrls.has(item.imageUrl)) continue;
    warmedUrls.add(item.imageUrl);
    const img = new Image();
    img.decoding = 'async';
    img.src = item.imageUrl;
  }
}

function applyCatalog(items: ExclusiveEmojiItem[], persistToStorage = true): void {
  const clean = items
    .filter((i) => i && typeof i.shortcode === 'string' && typeof i.imageUrl === 'string')
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  catalogItems = clean;
  catalogByShortcode = new Map(clean.map((i) => [i.shortcode, i]));
  catalogLoaded = true;

  if (persistToStorage && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(CATALOG_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage quota issues
    }
  }

  warmImageAssets(clean);
  for (const fn of listeners) {
    fn();
  }
}

loadInitialFromStorage();

export function getExclusiveCatalogSnapshot(): ExclusiveEmojiItem[] {
  return catalogItems;
}

export function getExclusiveByShortcode(shortcode: string): ExclusiveEmojiItem | undefined {
  return catalogByShortcode.get(shortcode);
}

export function isExclusiveShortcode(value: string): boolean {
  return EXCLUSIVE_SHORTCODE_EXACT.test(value);
}

export function containsExclusiveShortcode(text: string): boolean {
  if (!text || !text.includes(':p2p_')) return false;
  return /:p2p_[a-z0-9_]{2,32}:/.test(text);
}

export function setExclusiveCatalogFromWs(items: ExclusiveEmojiItem[]): void {
  applyCatalog(items, true);
}

export async function fetchExclusiveCatalog(force = false): Promise<ExclusiveEmojiItem[]> {
  if (!force && catalogLoaded && catalogItems.length > 0) {
    return catalogItems;
  }
  if (inFlightFetch) return inFlightFetch;

  inFlightFetch = (async () => {
    try {
      const res = await fetch('/api/exclusives', {
        method: 'GET',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
      });
      if (!res.ok) return catalogItems;
      const data = (await res.json()) as { emojis?: ExclusiveEmojiItem[] };
      if (Array.isArray(data.emojis)) {
        applyCatalog(data.emojis, true);
      }
      return catalogItems;
    } catch {
      return catalogItems;
    } finally {
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}

export function subscribeExclusiveCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useExclusiveEmojis(): {
  emojis: ExclusiveEmojiItem[];
  byShortcode: Map<string, ExclusiveEmojiItem>;
} {
  const [, setTick] = useState(0);

  useEffect(() => {
    const unsub = subscribeExclusiveCatalog(() => {
      setTick((t) => t + 1);
    });
    if (!catalogLoaded) {
      void fetchExclusiveCatalog();
    }
    return unsub;
  }, []);

  return {
    emojis: catalogItems,
    byShortcode: catalogByShortcode,
  };
}

export function formatTextForPlainNotification(text: string): string {
  if (!text || !text.includes(':p2p_')) return text;
  return text.replace(EXCLUSIVE_SHORTCODE_REGEX, (token) => {
    const found = catalogByShortcode.get(token);
    if (found) return `[${found.name}]`;
    const readable = token
      .replace(/^:p2p_|:$/g, '')
      .replace(/_/g, ' ')
      .trim();
    return readable ? `[${readable}]` : token;
  });
}
