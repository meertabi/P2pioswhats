import type {
  CallLogItem,
  ConversationSummary,
  EncryptedMessage,
  OfflineCachePreferences,
  OfflineMediaCategory,
  OfflineStorageBreakdown,
} from '../types/index.ts';

const OFFLINE_DB_NAME = 'p2p_chats_offline_v1';
const OFFLINE_DB_VERSION = 3;

const STORE_CONVERSATIONS = 'conversations';
const STORE_MESSAGES = 'messages';
const STORE_MEDIA = 'mediaCache';
const STORE_AVATARS = 'avatarCache';
const STORE_OUTBOX = 'outboxQueue';
const STORE_PREFS = 'cachePrefs';
const STORE_CALL_LOGS = 'callLogs';
const STORE_BLE_MESSAGES = 'bluetoothMessages';

export const DEFAULT_OFFLINE_CACHE_PREFS: OfflineCachePreferences = {
  autoManage: true,
  maxCacheMb: 150,
  keepRecentChats: 25,
  autoCacheImages: true,
  autoCacheVideos: false,
  autoCacheAttachments: false,
  offlineAccessEnabled: true,
};

interface CachedConversationRow {
  key: string;
  userId: string;
  conversationId: string;
  updatedAt: string;
  sizeBytes: number;
  conversation: ConversationSummary;
}

interface CachedMessageRow {
  key: string;
  userId: string;
  conversationId: string;
  messageId: string;
  createdAt: string;
  expiresAt: string | null;
  sizeBytes: number;
  envelope: EncryptedMessage;
}

interface CachedMediaRow {
  key: string;
  userId: string;
  attachmentId: string;
  conversationId: string;
  category: OfflineMediaCategory;
  sizeBytes: number;
  lastAccessedAt: number;
  createdAt: number;
  buffer: ArrayBuffer;
}

interface CachedAvatarRow {
  key: string;
  userId: string;
  avatarUrl: string;
  sizeBytes: number;
  lastAccessedAt: number;
  blob: Blob;
}

export interface QueuedOutboxMessage {
  key: string;
  userId: string;
  conversationId: string;
  clientId: string;
  createdAt: string;
  sizeBytes: number;
  ciphertext: string;
  iv: string;
  senderPublicKey: JsonWebKey;
  replyToId: string | null;
}

interface CachePrefsRow {
  userId: string;
  prefs: OfflineCachePreferences;
  updatedAt: number;
}

interface CachedCallLogsRow {
  key: string;
  userId: string;
  conversationId: string;
  calls: CallLogItem[];
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openOfflineDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CONVERSATIONS)) {
        const store = db.createObjectStore(STORE_CONVERSATIONS, { keyPath: 'key' });
        store.createIndex('by_user', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MESSAGES)) {
        const store = db.createObjectStore(STORE_MESSAGES, { keyPath: 'key' });
        store.createIndex('by_user', 'userId', { unique: false });
        store.createIndex('by_user_conv', ['userId', 'conversationId'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        const store = db.createObjectStore(STORE_MEDIA, { keyPath: 'key' });
        store.createIndex('by_user', 'userId', { unique: false });
        store.createIndex('by_user_cat', ['userId', 'category'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_AVATARS)) {
        const store = db.createObjectStore(STORE_AVATARS, { keyPath: 'key' });
        store.createIndex('by_user', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const store = db.createObjectStore(STORE_OUTBOX, { keyPath: 'key' });
        store.createIndex('by_user', 'userId', { unique: false });
        store.createIndex('by_user_conv', ['userId', 'conversationId'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_PREFS)) {
        db.createObjectStore(STORE_PREFS, { keyPath: 'userId' });
      }
      if (!db.objectStoreNames.contains(STORE_CALL_LOGS)) {
        const store = db.createObjectStore(STORE_CALL_LOGS, { keyPath: 'key' });
        store.createIndex('by_user', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_BLE_MESSAGES)) {
        const store = db.createObjectStore(STORE_BLE_MESSAGES, { keyPath: 'key' });
        store.createIndex('by_user', 'userId', { unique: false });
        store.createIndex('by_user_peer', ['userId', 'peerKey'], { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open offline database'));
    };
  });

  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function getAllByIndex<T>(index: IDBIndex, query: IDBValidKey | IDBKeyRange): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const req = index.getAll(query);
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

function getOne<T>(store: IDBObjectStore, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function jsonByteSize(obj: unknown): number {
  try {
    return new Blob([JSON.stringify(obj)]).size;
  } catch {
    return 512;
  }
}

// Strict E2EE invariant: NEVER store plaintext, decryptedMeta, or transient UI error flags offline.
export function stripPlaintextFromMessage(msg: EncryptedMessage): EncryptedMessage {
  return {
    id: msg.id,
    clientId: msg.clientId,
    conversationId: msg.conversationId,
    senderId: msg.senderId,
    ciphertext: msg.ciphertext,
    iv: msg.iv,
    senderPublicKey: msg.senderPublicKey,
    encryptionVersion: msg.encryptionVersion,
    messageType: msg.messageType,
    replyToId: msg.replyToId,
    editedAt: msg.editedAt,
    deletedForEveryone: msg.deletedForEveryone,
    deliveredAt: msg.deliveredAt,
    readAt: msg.readAt,
    expiresAt: msg.expiresAt ?? null,
    createdAt: msg.createdAt,
    reactions: msg.reactions ? msg.reactions.map((r) => ({ userId: r.userId, emoji: r.emoji, createdAt: r.createdAt })) : [],
    attachment: msg.attachment
      ? {
          id: msg.attachment.id,
          encryptedMeta: msg.attachment.encryptedMeta,
          encryptedMetaIv: msg.attachment.encryptedMetaIv,
          mimeCategory: msg.attachment.mimeCategory,
          fileSizeBytes: msg.attachment.fileSizeBytes,
          sha256Ciphertext: msg.attachment.sha256Ciphertext,
        }
      : null,
    deliveryState: msg.deliveryState === 'queued' ? 'queued' : undefined,
  };
}

export function stripPlaintextFromConversation(conv: ConversationSummary): ConversationSummary {
  return {
    ...conv,
    lastMessage: conv.lastMessage
      ? {
          id: conv.lastMessage.id,
          senderId: conv.lastMessage.senderId,
          ciphertext: conv.lastMessage.ciphertext,
          iv: conv.lastMessage.iv,
          senderPublicKey: conv.lastMessage.senderPublicKey,
          messageType: conv.lastMessage.messageType,
          deletedForEveryone: conv.lastMessage.deletedForEveryone,
          deliveredAt: conv.lastMessage.deliveredAt,
          readAt: conv.lastMessage.readAt,
          createdAt: conv.lastMessage.createdAt,
        }
      : null,
  };
}

export async function getOfflineCachePrefs(userId: string): Promise<OfflineCachePreferences> {
  if (!userId) return DEFAULT_OFFLINE_CACHE_PREFS;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_PREFS, 'readonly');
    const row = await getOne<CachePrefsRow>(tx.objectStore(STORE_PREFS), userId);
    if (!row?.prefs) return DEFAULT_OFFLINE_CACHE_PREFS;
    return { ...DEFAULT_OFFLINE_CACHE_PREFS, ...row.prefs };
  } catch {
    return DEFAULT_OFFLINE_CACHE_PREFS;
  }
}

export async function saveOfflineCachePrefs(
  userId: string,
  partial: Partial<OfflineCachePreferences>
): Promise<OfflineCachePreferences> {
  const current = await getOfflineCachePrefs(userId);
  const next: OfflineCachePreferences = {
    ...current,
    ...partial,
    maxCacheMb: Math.max(25, Math.min(2048, Number(partial.maxCacheMb ?? current.maxCacheMb) || 150)),
    keepRecentChats: Math.max(5, Math.min(200, Number(partial.keepRecentChats ?? current.keepRecentChats) || 25)),
  };
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_PREFS, 'readwrite');
    tx.objectStore(STORE_PREFS).put({ userId, prefs: next, updatedAt: Date.now() } satisfies CachePrefsRow);
    await txDone(tx);
    if (next.autoManage) {
      void enforceOfflineCacheLimits(userId);
    }
  } catch {
    // Non-fatal
  }
  return next;
}

export async function saveCachedConversations(
  userId: string,
  conversations: ConversationSummary[]
): Promise<void> {
  if (!userId) return;
  const prefs = await getOfflineCachePrefs(userId);
  if (!prefs.offlineAccessEnabled) return;
  try {
    const db = await openOfflineDb();
    const existing = await getAllByIndex<CachedConversationRow>(
      db.transaction(STORE_CONVERSATIONS, 'readonly').objectStore(STORE_CONVERSATIONS).index('by_user'),
      userId
    );
    const activeIds = new Set(conversations.map((c) => c.id));
    const tx = db.transaction(STORE_CONVERSATIONS, 'readwrite');
    const store = tx.objectStore(STORE_CONVERSATIONS);

    for (const old of existing) {
      if (!activeIds.has(old.conversationId)) {
        store.delete(old.key);
      }
    }

    for (const conv of conversations) {
      const sanitized = stripPlaintextFromConversation(conv);
      store.put({
        key: `${userId}:${conv.id}`,
        userId,
        conversationId: conv.id,
        updatedAt: conv.updatedAt,
        sizeBytes: jsonByteSize(sanitized),
        conversation: sanitized,
      } satisfies CachedConversationRow);
    }
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function loadCachedConversations(userId: string): Promise<ConversationSummary[]> {
  if (!userId) return [];
  const prefs = await getOfflineCachePrefs(userId);
  if (!prefs.offlineAccessEnabled) return [];
  try {
    const db = await openOfflineDb();
    const rows = await getAllByIndex<CachedConversationRow>(
      db.transaction(STORE_CONVERSATIONS, 'readonly').objectStore(STORE_CONVERSATIONS).index('by_user'),
      userId
    );
    return rows
      .map((r) => r.conversation)
      .sort((a, b) => {
        if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
  } catch {
    return [];
  }
}

export async function saveCachedMessages(
  userId: string,
  conversationId: string,
  msgs: EncryptedMessage[],
  replaceLatestWindow = false
): Promise<void> {
  if (!userId || !conversationId) return;
  const prefs = await getOfflineCachePrefs(userId);
  if (!prefs.offlineAccessEnabled) return;
  try {
    const db = await openOfflineDb();
    const nowIso = new Date().toISOString();
    const tx = db.transaction(STORE_MESSAGES, 'readwrite');
    const store = tx.objectStore(STORE_MESSAGES);

    if (replaceLatestWindow) {
      const existing = await getAllByIndex<CachedMessageRow>(
        store.index('by_user_conv'),
        [userId, conversationId]
      );
      const keepIds = new Set(msgs.map((m) => m.id));
      for (const row of existing) {
        if ((row.expiresAt && row.expiresAt <= nowIso) || !keepIds.has(row.messageId)) {
          store.delete(row.key);
        }
      }
    }

    for (const msg of msgs) {
      if (msg.expiresAt && msg.expiresAt <= nowIso) continue;
      if (msg.deliveryState === 'queued') continue;
      const sanitized = stripPlaintextFromMessage(msg);
      store.put({
        key: `${userId}:${msg.id}`,
        userId,
        conversationId,
        messageId: msg.id,
        createdAt: msg.createdAt,
        expiresAt: msg.expiresAt ?? null,
        sizeBytes: jsonByteSize(sanitized),
        envelope: sanitized,
      } satisfies CachedMessageRow);
    }
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function loadCachedMessages(
  userId: string,
  conversationId: string,
  clearedBeforeAt?: string | null
): Promise<EncryptedMessage[]> {
  if (!userId || !conversationId) return [];
  const prefs = await getOfflineCachePrefs(userId);
  if (!prefs.offlineAccessEnabled) return [];
  try {
    const db = await openOfflineDb();
    const rows = await getAllByIndex<CachedMessageRow>(
      db.transaction(STORE_MESSAGES, 'readonly').objectStore(STORE_MESSAGES).index('by_user_conv'),
      [userId, conversationId]
    );
    const nowIso = new Date().toISOString();
    const expiredKeys: string[] = [];
    const valid: EncryptedMessage[] = [];

    for (const row of rows) {
      if (row.expiresAt && row.expiresAt <= nowIso) {
        expiredKeys.push(row.key);
        continue;
      }
      if (clearedBeforeAt && row.createdAt <= clearedBeforeAt) {
        expiredKeys.push(row.key);
        continue;
      }
      valid.push(row.envelope);
    }

    if (expiredKeys.length > 0) {
      const delTx = db.transaction(STORE_MESSAGES, 'readwrite');
      const store = delTx.objectStore(STORE_MESSAGES);
      for (const k of expiredKeys) store.delete(k);
    }

    return valid.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  } catch {
    return [];
  }
}

export async function removeCachedConversationData(
  userId: string,
  conversationId: string
): Promise<void> {
  if (!userId || !conversationId) return;
  try {
    const db = await openOfflineDb();
    const msgRows = await getAllByIndex<CachedMessageRow>(
      db.transaction(STORE_MESSAGES, 'readonly').objectStore(STORE_MESSAGES).index('by_user_conv'),
      [userId, conversationId]
    );
    const mediaRows = await getAllByIndex<CachedMediaRow>(
      db.transaction(STORE_MEDIA, 'readonly').objectStore(STORE_MEDIA).index('by_user'),
      userId
    );
    const tx = db.transaction([STORE_MESSAGES, STORE_MEDIA, STORE_CONVERSATIONS, STORE_CALL_LOGS], 'readwrite');
    const msgStore = tx.objectStore(STORE_MESSAGES);
    for (const r of msgRows) msgStore.delete(r.key);
    const mediaStore = tx.objectStore(STORE_MEDIA);
    for (const r of mediaRows) {
      if (r.conversationId === conversationId) mediaStore.delete(r.key);
    }
    tx.objectStore(STORE_CONVERSATIONS).delete(`${userId}:${conversationId}`);
    tx.objectStore(STORE_CALL_LOGS).delete(`${userId}:${conversationId}`);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function saveCachedConversationCalls(
  userId: string,
  conversationId: string,
  calls: CallLogItem[]
): Promise<void> {
  if (!userId || !conversationId) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_CALL_LOGS, 'readwrite');
    tx.objectStore(STORE_CALL_LOGS).put({
      key: `${userId}:${conversationId}`,
      userId,
      conversationId,
      calls,
      updatedAt: Date.now(),
    } satisfies CachedCallLogsRow);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function loadCachedConversationCalls(
  userId: string,
  conversationId: string
): Promise<CallLogItem[]> {
  if (!userId || !conversationId) return [];
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_CALL_LOGS, 'readonly');
    const row = await getOne<CachedCallLogsRow>(
      tx.objectStore(STORE_CALL_LOGS),
      `${userId}:${conversationId}`
    );
    return Array.isArray(row?.calls) ? row.calls : [];
  } catch {
    return [];
  }
}

export async function removeCachedMessage(userId: string, messageId: string): Promise<void> {
  if (!userId || !messageId) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MESSAGES, 'readwrite');
    tx.objectStore(STORE_MESSAGES).delete(`${userId}:${messageId}`);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function cacheEncryptedMediaBuffer(params: {
  userId: string;
  attachmentId: string;
  conversationId: string;
  category: OfflineMediaCategory;
  buffer: ArrayBuffer;
}): Promise<void> {
  if (!params.userId || !params.attachmentId || params.buffer.byteLength === 0) return;
  const prefs = await getOfflineCachePrefs(params.userId);
  if (!prefs.offlineAccessEnabled) return;
  if (params.buffer.byteLength > 25 * 1024 * 1024) return; // avoid blowing quota with huge single blobs
  try {
    const db = await openOfflineDb();
    const now = Date.now();
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).put({
      key: `${params.userId}:${params.attachmentId}`,
      userId: params.userId,
      attachmentId: params.attachmentId,
      conversationId: params.conversationId,
      category: params.category,
      sizeBytes: params.buffer.byteLength,
      lastAccessedAt: now,
      createdAt: now,
      buffer: params.buffer.slice(0),
    } satisfies CachedMediaRow);
    await txDone(tx);
    if (prefs.autoManage) {
      void enforceOfflineCacheLimits(params.userId);
    }
  } catch {
    // Non-fatal
  }
}

export async function getCachedEncryptedMediaBuffer(
  userId: string,
  attachmentId: string
): Promise<ArrayBuffer | null> {
  if (!userId || !attachmentId) return null;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    const row = await getOne<CachedMediaRow>(store, `${userId}:${attachmentId}`);
    if (!row) return null;
    row.lastAccessedAt = Date.now();
    store.put(row);
    return row.buffer;
  } catch {
    return null;
  }
}

export async function removeCachedEncryptedMediaBuffer(
  userId: string,
  attachmentId: string
): Promise<void> {
  if (!userId || !attachmentId) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).delete(`${userId}:${attachmentId}`);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

// Offline queued messages (encrypted envelopes only!)
export async function enqueueOutboxMessage(item: Omit<QueuedOutboxMessage, 'key' | 'sizeBytes'>): Promise<void> {
  const db = await openOfflineDb();
  const full: QueuedOutboxMessage = {
    ...item,
    key: `${item.userId}:${item.clientId}`,
    sizeBytes: jsonByteSize(item),
  };
  const tx = db.transaction(STORE_OUTBOX, 'readwrite');
  tx.objectStore(STORE_OUTBOX).put(full);
  await txDone(tx);
}

export async function listOutboxMessages(userId: string): Promise<QueuedOutboxMessage[]> {
  if (!userId) return [];
  try {
    const db = await openOfflineDb();
    const rows = await getAllByIndex<QueuedOutboxMessage>(
      db.transaction(STORE_OUTBOX, 'readonly').objectStore(STORE_OUTBOX).index('by_user'),
      userId
    );
    return rows.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  } catch {
    return [];
  }
}

export async function removeOutboxMessage(userId: string, clientId: string): Promise<void> {
  if (!userId || !clientId) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    tx.objectStore(STORE_OUTBOX).delete(`${userId}:${clientId}`);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

// Avatar cache (in-memory deduplication + IndexedDB Blob persistence)
const memoryAvatarUrls = new Map<string, string>();
const inflightAvatarLoads = new Map<string, Promise<string | null>>();

export function invalidateAvatarCache(avatarUrl?: string | null): void {
  if (!avatarUrl) return;
  const existing = memoryAvatarUrls.get(avatarUrl);
  if (existing && existing.startsWith('blob:')) {
    URL.revokeObjectURL(existing);
  }
  memoryAvatarUrls.delete(avatarUrl);
  void openOfflineDb()
    .then(async (db) => {
      const tx = db.transaction(STORE_AVATARS, 'readwrite');
      const store = tx.objectStore(STORE_AVATARS);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result as CachedAvatarRow[]) || [];
        for (const r of rows) {
          if (r.avatarUrl === avatarUrl) store.delete(r.key);
        }
      };
    })
    .catch(() => {});
}

export async function resolveCachedAvatarUrl(
  avatarUrl: string,
  userScope = 'shared'
): Promise<string | null> {
  if (!avatarUrl || !avatarUrl.startsWith('/api/avatars/')) return avatarUrl;
  const cachedMem = memoryAvatarUrls.get(avatarUrl);
  if (cachedMem) return cachedMem;

  const existingInflight = inflightAvatarLoads.get(avatarUrl);
  if (existingInflight) return existingInflight;

  const task = (async () => {
    try {
      const db = await openOfflineDb();
      const txRead = db.transaction(STORE_AVATARS, 'readonly');
      const cachedRow = await getOne<CachedAvatarRow>(
        txRead.objectStore(STORE_AVATARS),
        `${userScope}:${avatarUrl}`
      );
      if (cachedRow?.blob && cachedRow.blob.size > 0) {
        const objUrl = URL.createObjectURL(cachedRow.blob);
        memoryAvatarUrls.set(avatarUrl, objUrl);
        return objUrl;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return null;
      }

      const res = await fetch(avatarUrl, { credentials: 'include' });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (blob.size <= 0) return null;

      const txWrite = db.transaction(STORE_AVATARS, 'readwrite');
      txWrite.objectStore(STORE_AVATARS).put({
        key: `${userScope}:${avatarUrl}`,
        userId: userScope,
        avatarUrl,
        sizeBytes: blob.size,
        lastAccessedAt: Date.now(),
        blob,
      } satisfies CachedAvatarRow);
      await txDone(txWrite).catch(() => {});

      const objUrl = URL.createObjectURL(blob);
      memoryAvatarUrls.set(avatarUrl, objUrl);
      return objUrl;
    } catch {
      return null;
    } finally {
      inflightAvatarLoads.delete(avatarUrl);
    }
  })();

  inflightAvatarLoads.set(avatarUrl, task);
  return task;
}

export async function enforceOfflineCacheLimits(userId: string): Promise<void> {
  if (!userId) return;
  try {
    const prefs = await getOfflineCachePrefs(userId);
    const db = await openOfflineDb();

    // 1. Prune expired messages + messages outside keepRecentChats
    const convs = await getAllByIndex<CachedConversationRow>(
      db.transaction(STORE_CONVERSATIONS, 'readonly').objectStore(STORE_CONVERSATIONS).index('by_user'),
      userId
    );
    const keepIds = new Set(
      convs
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        .slice(0, prefs.keepRecentChats)
        .map((c) => c.conversationId)
    );

    const allMsgs = await getAllByIndex<CachedMessageRow>(
      db.transaction(STORE_MESSAGES, 'readonly').objectStore(STORE_MESSAGES).index('by_user'),
      userId
    );
    const nowIso = new Date().toISOString();
    const msgTx = db.transaction(STORE_MESSAGES, 'readwrite');
    const msgStore = msgTx.objectStore(STORE_MESSAGES);
    for (const m of allMsgs) {
      if ((m.expiresAt && m.expiresAt <= nowIso) || (keepIds.size > 0 && !keepIds.has(m.conversationId))) {
        msgStore.delete(m.key);
      }
    }
    await txDone(msgTx).catch(() => {});

    // 2. Enforce total maxCacheMb with LRU eviction on media & avatars
    const maxBytes = prefs.maxCacheMb * 1024 * 1024;
    const breakdown = await getOfflineStorageBreakdown(userId);
    let excess = breakdown.totalLocalBytes - maxBytes;
    if (excess <= 0) return;

    const mediaRows = await getAllByIndex<CachedMediaRow>(
      db.transaction(STORE_MEDIA, 'readonly').objectStore(STORE_MEDIA).index('by_user'),
      userId
    );
    mediaRows.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

    if (mediaRows.length > 0) {
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      const store = tx.objectStore(STORE_MEDIA);
      for (const row of mediaRows) {
        if (excess <= 0) break;
        store.delete(row.key);
        excess -= row.sizeBytes;
      }
      await txDone(tx).catch(() => {});
    }

    if (excess > 0) {
      const avatars = await getAllByIndex<CachedAvatarRow>(
        db.transaction(STORE_AVATARS, 'readonly').objectStore(STORE_AVATARS).index('by_user'),
        'shared'
      );
      avatars.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
      const tx = db.transaction(STORE_AVATARS, 'readwrite');
      const store = tx.objectStore(STORE_AVATARS);
      for (const av of avatars) {
        if (excess <= 0) break;
        store.delete(av.key);
        excess -= av.sizeBytes;
      }
      await txDone(tx).catch(() => {});
    }
  } catch {
    // Non-fatal
  }
}

export async function getOfflineStorageBreakdown(userId: string): Promise<OfflineStorageBreakdown> {
  const empty: OfflineStorageBreakdown = {
    messagesBytes: 0,
    imagesBytes: 0,
    videosBytes: 0,
    documentsBytes: 0,
    otherBytes: 0,
    avatarsBytes: 0,
    outboxBytes: 0,
    totalLocalBytes: 0,
    messageCount: 0,
    conversationCount: 0,
    imageCount: 0,
    videoCount: 0,
    documentCount: 0,
    otherCount: 0,
    avatarCount: 0,
    outboxCount: 0,
    browserUsageBytes: null,
    browserQuotaBytes: null,
    persisted: null,
  };

  try {
    if (typeof navigator !== 'undefined' && navigator.storage) {
      if (typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate().catch(() => null);
        if (est) {
          empty.browserUsageBytes = typeof est.usage === 'number' ? est.usage : null;
          empty.browserQuotaBytes = typeof est.quota === 'number' ? est.quota : null;
        }
      }
      if (typeof navigator.storage.persisted === 'function') {
        empty.persisted = await navigator.storage.persisted().catch(() => null);
      }
    }

    if (!userId) return empty;
    const db = await openOfflineDb();
    const [convs, msgs, media, avatars, outbox] = await Promise.all([
      getAllByIndex<CachedConversationRow>(
        db.transaction(STORE_CONVERSATIONS, 'readonly').objectStore(STORE_CONVERSATIONS).index('by_user'),
        userId
      ),
      getAllByIndex<CachedMessageRow>(
        db.transaction(STORE_MESSAGES, 'readonly').objectStore(STORE_MESSAGES).index('by_user'),
        userId
      ),
      getAllByIndex<CachedMediaRow>(
        db.transaction(STORE_MEDIA, 'readonly').objectStore(STORE_MEDIA).index('by_user'),
        userId
      ),
      new Promise<CachedAvatarRow[]>((resolve) => {
        const req = db.transaction(STORE_AVATARS, 'readonly').objectStore(STORE_AVATARS).getAll();
        req.onsuccess = () => resolve((req.result as CachedAvatarRow[]) || []);
        req.onerror = () => resolve([]);
      }),
      getAllByIndex<QueuedOutboxMessage>(
        db.transaction(STORE_OUTBOX, 'readonly').objectStore(STORE_OUTBOX).index('by_user'),
        userId
      ),
    ]);

    empty.conversationCount = convs.length;
    empty.messageCount = msgs.length;
    empty.messagesBytes =
      convs.reduce((acc, c) => acc + c.sizeBytes, 0) +
      msgs.reduce((acc, m) => acc + m.sizeBytes, 0);

    for (const m of media) {
      if (m.category === 'image') {
        empty.imagesBytes += m.sizeBytes;
        empty.imageCount += 1;
      } else if (m.category === 'video') {
        empty.videosBytes += m.sizeBytes;
        empty.videoCount += 1;
      } else if (m.category === 'document') {
        empty.documentsBytes += m.sizeBytes;
        empty.documentCount += 1;
      } else {
        empty.otherBytes += m.sizeBytes;
        empty.otherCount += 1;
      }
    }

    empty.avatarCount = avatars.length;
    empty.avatarsBytes = avatars.reduce((acc, a) => acc + a.sizeBytes, 0);
    empty.outboxCount = outbox.length;
    empty.outboxBytes = outbox.reduce((acc, o) => acc + o.sizeBytes, 0);

    empty.totalLocalBytes =
      empty.messagesBytes +
      empty.imagesBytes +
      empty.videosBytes +
      empty.documentsBytes +
      empty.otherBytes +
      empty.avatarsBytes +
      empty.outboxBytes;

    return empty;
  } catch {
    return empty;
  }
}

export async function requestPersistentLocalStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore
  }
  return false;
}

export async function clearOfflineCacheCategory(
  userId: string,
  target: 'images' | 'videos' | 'documents' | 'temporary' | 'all'
): Promise<void> {
  if (!userId) return;
  try {
    const db = await openOfflineDb();

    if (target === 'images' || target === 'videos' || target === 'documents') {
      const cat: OfflineMediaCategory =
        target === 'images' ? 'image' : target === 'videos' ? 'video' : 'document';
      const rows = await getAllByIndex<CachedMediaRow>(
        db.transaction(STORE_MEDIA, 'readonly').objectStore(STORE_MEDIA).index('by_user_cat'),
        [userId, cat]
      );
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      const store = tx.objectStore(STORE_MEDIA);
      for (const r of rows) store.delete(r.key);
      await txDone(tx);
      return;
    }

    if (target === 'temporary') {
      const otherRows = await getAllByIndex<CachedMediaRow>(
        db.transaction(STORE_MEDIA, 'readonly').objectStore(STORE_MEDIA).index('by_user_cat'),
        [userId, 'other']
      );
      const tx = db.transaction([STORE_MEDIA, STORE_AVATARS], 'readwrite');
      const mediaStore = tx.objectStore(STORE_MEDIA);
      for (const r of otherRows) mediaStore.delete(r.key);
      tx.objectStore(STORE_AVATARS).clear();
      for (const url of memoryAvatarUrls.values()) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      }
      memoryAvatarUrls.clear();
      await txDone(tx);
      return;
    }

    const [convs, msgs, media, callRows] = await Promise.all([
      getAllByIndex<CachedConversationRow>(
        db.transaction(STORE_CONVERSATIONS, 'readonly').objectStore(STORE_CONVERSATIONS).index('by_user'),
        userId
      ),
      getAllByIndex<CachedMessageRow>(
        db.transaction(STORE_MESSAGES, 'readonly').objectStore(STORE_MESSAGES).index('by_user'),
        userId
      ),
      getAllByIndex<CachedMediaRow>(
        db.transaction(STORE_MEDIA, 'readonly').objectStore(STORE_MEDIA).index('by_user'),
        userId
      ),
      getAllByIndex<CachedCallLogsRow>(
        db.transaction(STORE_CALL_LOGS, 'readonly').objectStore(STORE_CALL_LOGS).index('by_user'),
        userId
      ),
    ]);
    const tx = db.transaction(
      [STORE_CONVERSATIONS, STORE_MESSAGES, STORE_MEDIA, STORE_AVATARS, STORE_CALL_LOGS],
      'readwrite'
    );
    const cStore = tx.objectStore(STORE_CONVERSATIONS);
    for (const c of convs) cStore.delete(c.key);
    const mStore = tx.objectStore(STORE_MESSAGES);
    for (const m of msgs) mStore.delete(m.key);
    const fStore = tx.objectStore(STORE_MEDIA);
    for (const f of media) fStore.delete(f.key);
    const callStore = tx.objectStore(STORE_CALL_LOGS);
    for (const cr of callRows) callStore.delete(cr.key);
    tx.objectStore(STORE_AVATARS).clear();
    for (const url of memoryAvatarUrls.values()) {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    }
    memoryAvatarUrls.clear();
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export interface BluetoothStoredMessage {
  key: string;
  userId: string;
  peerKey: string;
  peerUserId: string | null;
  peerUsername: string | null;
  peerDisplayName: string;
  peerAvatarUrl: string | null;
  peerVerified: boolean;
  peerPublicKeyJwk: JsonWebKey | null;
  messageId: string;
  mine: boolean;
  senderLabel: string;
  text: string;
  ts: string;
  encryptedOverBle: boolean;
  deliveryState: 'sending' | 'sent' | 'delivered' | 'synced';
  syncedOnline: boolean;
}

export interface BluetoothStoredThread {
  peerKey: string;
  peerUserId: string | null;
  peerUsername: string | null;
  peerDisplayName: string;
  peerAvatarUrl: string | null;
  peerVerified: boolean;
  peerPublicKeyJwk: JsonWebKey | null;
  lastActivityAt: string;
  unsyncedCount: number;
  messages: BluetoothStoredMessage[];
}

export async function saveBluetoothThreadMessage(
  item: Omit<BluetoothStoredMessage, 'key'>
): Promise<BluetoothStoredMessage> {
  const full: BluetoothStoredMessage = {
    ...item,
    key: `${item.userId}:${item.peerKey}:${item.messageId}`,
  };
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_BLE_MESSAGES, 'readwrite');
    tx.objectStore(STORE_BLE_MESSAGES).put(full);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
  return full;
}

export async function listBluetoothThreads(userId: string): Promise<BluetoothStoredThread[]> {
  if (!userId) return [];
  try {
    const db = await openOfflineDb();
    const rows = await getAllByIndex<BluetoothStoredMessage>(
      db.transaction(STORE_BLE_MESSAGES, 'readonly').objectStore(STORE_BLE_MESSAGES).index('by_user'),
      userId
    );
    const grouped = new Map<string, BluetoothStoredThread>();
    for (const row of rows) {
      let thread = grouped.get(row.peerKey);
      if (!thread) {
        thread = {
          peerKey: row.peerKey,
          peerUserId: row.peerUserId,
          peerUsername: row.peerUsername,
          peerDisplayName: row.peerDisplayName,
          peerAvatarUrl: row.peerAvatarUrl,
          peerVerified: row.peerVerified,
          peerPublicKeyJwk: row.peerPublicKeyJwk,
          lastActivityAt: row.ts,
          unsyncedCount: 0,
          messages: [],
        };
        grouped.set(row.peerKey, thread);
      }
      if (row.peerUserId) thread.peerUserId = row.peerUserId;
      if (row.peerUsername) thread.peerUsername = row.peerUsername;
      if (row.peerDisplayName) thread.peerDisplayName = row.peerDisplayName;
      if (row.peerAvatarUrl) thread.peerAvatarUrl = row.peerAvatarUrl;
      if (row.peerVerified) thread.peerVerified = true;
      if (row.peerPublicKeyJwk) thread.peerPublicKeyJwk = row.peerPublicKeyJwk;
      if (row.ts > thread.lastActivityAt) thread.lastActivityAt = row.ts;
      if (!row.syncedOnline) thread.unsyncedCount += 1;
      thread.messages.push(row);
    }
    const list = Array.from(grouped.values());
    for (const t of list) {
      t.messages.sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());
    }
    return list.sort((a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime());
  } catch {
    return [];
  }
}

export async function markBluetoothMessageDelivered(
  userId: string,
  peerKey: string,
  messageId: string
): Promise<void> {
  if (!userId || !peerKey || !messageId) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_BLE_MESSAGES, 'readwrite');
    const store = tx.objectStore(STORE_BLE_MESSAGES);
    const key = `${userId}:${peerKey}:${messageId}`;
    const existing = await getOne<BluetoothStoredMessage>(store, key);
    if (existing) {
      existing.deliveryState = existing.syncedOnline ? 'synced' : 'delivered';
      store.put(existing);
    }
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function markBluetoothMessagesSynced(
  userId: string,
  keys: string[]
): Promise<void> {
  if (!userId || keys.length === 0) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_BLE_MESSAGES, 'readwrite');
    const store = tx.objectStore(STORE_BLE_MESSAGES);
    for (const key of keys) {
      const existing = await getOne<BluetoothStoredMessage>(store, key);
      if (existing && existing.userId === userId) {
        existing.syncedOnline = true;
        existing.deliveryState = 'synced';
        store.put(existing);
      }
    }
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function clearAllOfflineDataForUser(userId?: string | null): Promise<void> {
  try {
    for (const url of memoryAvatarUrls.values()) {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    }
    memoryAvatarUrls.clear();
    const db = await openOfflineDb();
    if (!userId) {
      const tx = db.transaction(
        [
          STORE_CONVERSATIONS,
          STORE_MESSAGES,
          STORE_MEDIA,
          STORE_AVATARS,
          STORE_OUTBOX,
          STORE_PREFS,
          STORE_CALL_LOGS,
          STORE_BLE_MESSAGES,
        ],
        'readwrite'
      );
      tx.objectStore(STORE_CONVERSATIONS).clear();
      tx.objectStore(STORE_MESSAGES).clear();
      tx.objectStore(STORE_MEDIA).clear();
      tx.objectStore(STORE_AVATARS).clear();
      tx.objectStore(STORE_OUTBOX).clear();
      tx.objectStore(STORE_PREFS).clear();
      tx.objectStore(STORE_CALL_LOGS).clear();
      tx.objectStore(STORE_BLE_MESSAGES).clear();
      await txDone(tx);
      return;
    }

    await clearOfflineCacheCategory(userId, 'all');
    const [outbox, bleRows] = await Promise.all([
      listOutboxMessages(userId),
      getAllByIndex<BluetoothStoredMessage>(
        db.transaction(STORE_BLE_MESSAGES, 'readonly').objectStore(STORE_BLE_MESSAGES).index('by_user'),
        userId
      ),
    ]);
    const tx = db.transaction([STORE_OUTBOX, STORE_PREFS, STORE_BLE_MESSAGES], 'readwrite');
    const obStore = tx.objectStore(STORE_OUTBOX);
    for (const o of outbox) obStore.delete(o.key);
    const bleStore = tx.objectStore(STORE_BLE_MESSAGES);
    for (const b of bleRows) bleStore.delete(b.key);
    tx.objectStore(STORE_PREFS).delete(userId);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}
