/**
 * Genuine End-to-End Encryption (E2EE) Module for p2p chats
 * Uses standard Web Crypto API primitives ONLY (no custom cryptographic algorithms):
 *  - ECDH (P-256) for asymmetric key-pair generation and peer key exchange
 *  - HKDF (SHA-256) for deriving conversation-specific AES-256-GCM keys
 *  - AES-256-GCM (96-bit random IV per encryption) for authenticated message & file encryption
 *  - PBKDF2 (SHA-256, 600,000 iterations) + AES-256-GCM for encrypted private-key backups
 *  - IndexedDB for secure local device key storage (private keys NEVER sent to server in plaintext)
 */

import type { EncryptedAttachmentMeta } from '../types/index.ts';

const DB_NAME = 'p2p_chats_keystore';
const STORE_NAME = 'identity_keys';
const HKDF_INFO = new TextEncoder().encode('p2p-chats-e2ee-v1');

export interface StoredIdentityKeys {
  userId: string;
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
  fingerprint: string;
  createdAt: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'userId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadDeviceKeys(userId: string): Promise<StoredIdentityKeys | null> {
  const db = await openKeyDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(userId);
    req.onsuccess = () => resolve((req.result as StoredIdentityKeys | undefined) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveDeviceKeys(keys: StoredIdentityKeys): Promise<void> {
  const db = await openKeyDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(keys);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function clearDeviceKeys(userId: string): Promise<void> {
  const db = await openKeyDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(userId);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function loadDeviceKeyHistory(userId: string): Promise<StoredIdentityKeys[]> {
  if (!userId) return [];
  try {
    const db = await openKeyDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(`${userId}::history`);
      req.onsuccess = () => {
        const res = req.result as { userId: string; history?: StoredIdentityKeys[] } | undefined;
        resolve(Array.isArray(res?.history) ? res.history : []);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function saveDeviceKeyHistory(
  userId: string,
  history: StoredIdentityKeys[]
): Promise<void> {
  if (!userId) return;
  try {
    const db = await openKeyDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put({
        userId: `${userId}::history`,
        history: history.slice(0, 12),
      });
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function clearDeviceKeyHistory(userId: string): Promise<void> {
  if (!userId) return;
  await clearDeviceKeys(`${userId}::history`).catch(() => {});
}

export async function computePublicKeyFingerprint(publicKeyJwk: JsonWebKey): Promise<string> {
  const canonical = JSON.stringify({
    crv: publicKeyJwk.crv,
    kty: publicKeyJwk.kty,
    x: publicKeyJwk.x,
    y: publicKeyJwk.y,
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return hex.match(/.{1,4}/g)?.slice(0, 8).join(' ') || hex;
}

export async function generateIdentityKeyPair(userId: string): Promise<StoredIdentityKeys> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const privateKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const fingerprint = await computePublicKeyFingerprint(publicKeyJwk);

  const record: StoredIdentityKeys = {
    userId,
    publicKeyJwk,
    privateKeyJwk,
    fingerprint,
    createdAt: new Date().toISOString(),
  };

  await saveDeviceKeys(record);
  return record;
}

export async function ensureIdentityKeys(userId: string): Promise<{ keys: StoredIdentityKeys; newlyCreated: boolean }> {
  const existing = await loadDeviceKeys(userId);
  if (existing) return { keys: existing, newlyCreated: false };
  const created = await generateIdentityKeyPair(userId);
  return { keys: created, newlyCreated: true };
}

export async function computeSafetyNumber(keyA: JsonWebKey, keyB: JsonWebKey): Promise<string> {
  const fpA = await computePublicKeyFingerprint(keyA);
  const fpB = await computePublicKeyFingerprint(keyB);
  const combined = [fpA, fpB].sort().join('::');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(combined));
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return hex.match(/.{1,5}/g)?.slice(0, 6).join('-') || hex;
}

// Secure in-memory session caches (never persisted to localStorage/sessionStorage; cleared on logout)
const sharedAesKeyCache = new Map<string, Promise<CryptoKey>>();
const decryptedMessageCache = new Map<
  string,
  { plaintext: string; attachmentMeta?: EncryptedAttachmentMeta }
>();

function buildKeyPairCacheKey(myPrivateKeyJwk: JsonWebKey, peerPublicKeyJwk: JsonWebKey): string {
  return `${myPrivateKeyJwk.x || ''}:${myPrivateKeyJwk.y || ''}::${peerPublicKeyJwk.x || ''}:${peerPublicKeyJwk.y || ''}`;
}

export function buildMessageDecryptCacheKey(
  messageId: string,
  editedAt: string | null,
  ciphertext: string,
  iv: string
): string {
  return `${messageId}|${editedAt || ''}|${iv}|${ciphertext.slice(0, 24)}:${ciphertext.length}`;
}

export function getCachedDecryptedMessage(
  cacheKey: string
): { plaintext: string; attachmentMeta?: EncryptedAttachmentMeta } | undefined {
  return decryptedMessageCache.get(cacheKey);
}

export function setCachedDecryptedMessage(
  cacheKey: string,
  value: { plaintext: string; attachmentMeta?: EncryptedAttachmentMeta }
): void {
  if (decryptedMessageCache.size > 3000) {
    const firstKey = decryptedMessageCache.keys().next().value;
    if (firstKey) decryptedMessageCache.delete(firstKey);
  }
  decryptedMessageCache.set(cacheKey, value);
}

export function purgeDecryptedMessageCache(messageId: string): void {
  const prefix = `${messageId}|`;
  for (const k of decryptedMessageCache.keys()) {
    if (k.startsWith(prefix)) {
      decryptedMessageCache.delete(k);
    }
  }
}

export function clearCryptoSessionCaches(): void {
  sharedAesKeyCache.clear();
  decryptedMessageCache.clear();
}

async function deriveSharedAesKeyUncached(
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<CryptoKey> {
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    myPrivateKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const publicKey = await crypto.subtle.importKey(
    'jwk',
    peerPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedSecretBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256
  );

  const hkdfKey = await crypto.subtle.importKey('raw', sharedSecretBits, 'HKDF', false, ['deriveKey']);
  const salt = new Uint8Array(32); // Deterministic zero salt per ECDH shared secret with HKDF info binding
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: HKDF_INFO,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function deriveSharedAesKey(
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<CryptoKey> {
  const cacheKey = buildKeyPairCacheKey(myPrivateKeyJwk, peerPublicKeyJwk);
  let pending = sharedAesKeyCache.get(cacheKey);
  if (!pending) {
    pending = deriveSharedAesKeyUncached(myPrivateKeyJwk, peerPublicKeyJwk).catch((err) => {
      sharedAesKeyCache.delete(cacheKey);
      throw err;
    });
    sharedAesKeyCache.set(cacheKey, pending);
  }
  return pending;
}

export async function encryptTextForPeer(
  plaintext: string,
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<{ ciphertext: string; iv: string }> {
  const aesKey = await deriveSharedAesKey(myPrivateKeyJwk, peerPublicKeyJwk);
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: ivBytes }, aesKey, encoded);
  return {
    ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
    iv: bytesToBase64(ivBytes),
  };
}

export async function decryptTextFromPeer(
  ciphertextB64: string,
  ivB64: string,
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<string> {
  const aesKey = await deriveSharedAesKey(myPrivateKeyJwk, peerPublicKeyJwk);
  const ivBytes = base64ToBytes(ivB64);
  const cipherBytes = base64ToBytes(ciphertextB64);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(ivBytes) },
    aesKey,
    toArrayBuffer(cipherBytes)
  );
  return new TextDecoder().decode(plainBuf);
}

export const PLAINTEXT_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB plaintext chunks
const CHUNK_MAGIC = new TextEncoder().encode('P2PCHNK1'); // 8 bytes

export function computeChunkedEncryptionPlan(fileSize: number): {
  totalChunks: number;
  expectedEncryptedSize: number;
  framingChunkSize: number;
} {
  const safeSize = Math.max(0, Math.floor(fileSize));
  const totalChunks = Math.max(1, Math.ceil(safeSize / PLAINTEXT_CHUNK_SIZE));
  // Each chunk record = 4B uint32 BE len + 12B IV + cipher (plain + 16B GCM tag) = plain + 32
  // Chunk 0 also prepends 8-byte 'P2PCHNK1' magic header
  const expectedEncryptedSize = CHUNK_MAGIC.length + safeSize + totalChunks * 32;
  return {
    totalChunks,
    expectedEncryptedSize,
    framingChunkSize: PLAINTEXT_CHUNK_SIZE + 64,
  };
}

export async function encryptAttachmentMetadata(
  metaJson: string,
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<{ encryptedMeta: string; encryptedMetaIv: string }> {
  const aesKey = await deriveSharedAesKey(myPrivateKeyJwk, peerPublicKeyJwk);
  const metaIv = crypto.getRandomValues(new Uint8Array(12));
  const encryptedMetaBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: metaIv },
    aesKey,
    new TextEncoder().encode(metaJson)
  );
  return {
    encryptedMeta: bytesToBase64(new Uint8Array(encryptedMetaBuf)),
    encryptedMetaIv: bytesToBase64(metaIv),
  };
}

export async function encryptSingleFileChunk(
  plainChunkBuffer: ArrayBuffer,
  chunkIndex: number,
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<Uint8Array> {
  const aesKey = await deriveSharedAesKey(myPrivateKeyJwk, peerPublicKeyJwk);
  const chunkIv = crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: chunkIv },
    aesKey,
    plainChunkBuffer
  );

  const recordLen = 12 + cipherBuf.byteLength;
  const headerPrefixLen = chunkIndex === 0 ? CHUNK_MAGIC.length : 0;
  const out = new Uint8Array(headerPrefixLen + 4 + recordLen);

  let offset = 0;
  if (chunkIndex === 0) {
    out.set(CHUNK_MAGIC, 0);
    offset += CHUNK_MAGIC.length;
  }

  const view = new DataView(out.buffer);
  view.setUint32(offset, recordLen, false);
  offset += 4;
  out.set(chunkIv, offset);
  offset += 12;
  out.set(new Uint8Array(cipherBuf), offset);

  return out;
}

export async function encryptFileForPeer(
  fileBytes: ArrayBuffer,
  metaJson: string,
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<{
  encryptedBlob: Blob;
  iv: string;
  encryptedMeta: string;
  encryptedMetaIv: string;
}> {
  const aesKey = await deriveSharedAesKey(myPrivateKeyJwk, peerPublicKeyJwk);
  const fileIv = crypto.getRandomValues(new Uint8Array(12));
  const metaIv = crypto.getRandomValues(new Uint8Array(12));

  const encryptedFileBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: fileIv },
    aesKey,
    fileBytes
  );
  const encryptedMetaBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: metaIv },
    aesKey,
    new TextEncoder().encode(metaJson)
  );

  // Store 12-byte IV prepended to ciphertext blob so blob itself is self-contained for decryption
  const combined = new Uint8Array(fileIv.length + encryptedFileBuf.byteLength);
  combined.set(fileIv, 0);
  combined.set(new Uint8Array(encryptedFileBuf), fileIv.length);

  return {
    encryptedBlob: new Blob([combined], { type: 'application/octet-stream' }),
    iv: bytesToBase64(fileIv),
    encryptedMeta: bytesToBase64(new Uint8Array(encryptedMetaBuf)),
    encryptedMetaIv: bytesToBase64(metaIv),
  };
}

function isChunkedEncryptedFormat(allBytes: Uint8Array): boolean {
  if (allBytes.length < CHUNK_MAGIC.length + 4 + 12 + 16) return false;
  for (let i = 0; i < CHUNK_MAGIC.length; i++) {
    if (allBytes[i] !== CHUNK_MAGIC[i]) return false;
  }
  return true;
}

export async function decryptFileToBlobAuto(
  encryptedBuffer: ArrayBuffer,
  mimeType: string,
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<Blob> {
  const aesKey = await deriveSharedAesKey(myPrivateKeyJwk, peerPublicKeyJwk);
  const allBytes = new Uint8Array(encryptedBuffer);

  if (isChunkedEncryptedFormat(allBytes)) {
    const view = new DataView(allBytes.buffer, allBytes.byteOffset, allBytes.byteLength);
    const decryptedParts: BlobPart[] = [];
    let offset = CHUNK_MAGIC.length;

    while (offset < allBytes.length) {
      if (offset + 4 > allBytes.length) {
        throw new Error('Truncated encrypted file chunk header.');
      }
      const recordLen = view.getUint32(offset, false);
      offset += 4;
      if (recordLen <= 12 || offset + recordLen > allBytes.length) {
        throw new Error('Corrupted encrypted file chunk length.');
      }
      const iv = allBytes.subarray(offset, offset + 12);
      const cipher = allBytes.subarray(offset + 12, offset + recordLen);
      offset += recordLen;

      const plainChunk = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(iv) },
        aesKey,
        toArrayBuffer(cipher)
      );
      decryptedParts.push(plainChunk);
    }

    return new Blob(decryptedParts, { type: mimeType || 'application/octet-stream' });
  }

  // Legacy single-shot encrypted format: [12-byte IV][ciphertext]
  if (allBytes.length <= 12) {
    throw new Error('Corrupted encrypted attachment.');
  }
  const iv = allBytes.slice(0, 12);
  const cipher = allBytes.slice(12);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    aesKey,
    toArrayBuffer(cipher)
  );
  return new Blob([plainBuf], { type: mimeType || 'application/octet-stream' });
}

export async function decryptFileFromPeer(
  encryptedBuffer: ArrayBuffer,
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyJwk: JsonWebKey
): Promise<ArrayBuffer> {
  const blob = await decryptFileToBlobAuto(
    encryptedBuffer,
    'application/octet-stream',
    myPrivateKeyJwk,
    peerPublicKeyJwk
  );
  return blob.arrayBuffer();
}

// Passphrase-based encrypted private-key backup (PBKDF2-SHA256 + AES-256-GCM)
export async function exportEncryptedKeyBackup(
  keys: StoredIdentityKeys,
  passphrase: string
): Promise<{ encryptedKeyBackup: string; salt: string; iv: string }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  const wrappingKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );

  const payload = new TextEncoder().encode(JSON.stringify(keys));
  const encryptedBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    wrappingKey,
    payload
  );

  return {
    encryptedKeyBackup: bytesToBase64(new Uint8Array(encryptedBuf)),
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
  };
}

export async function restoreEncryptedKeyBackup(
  encryptedKeyBackup: string,
  saltB64: string,
  ivB64: string,
  passphrase: string
): Promise<StoredIdentityKeys> {
  const salt = base64ToBytes(saltB64);
  const iv = base64ToBytes(ivB64);
  const cipherBytes = base64ToBytes(encryptedKeyBackup);

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  const wrappingKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: 600000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    toArrayBuffer(cipherBytes)
  );
  const keys = JSON.parse(new TextDecoder().decode(plainBuf)) as StoredIdentityKeys;
  await saveDeviceKeys(keys);
  return keys;
}
