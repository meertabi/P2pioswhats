import crypto from 'node:crypto';
import { db } from './db.ts';
import { encryptServerEnvelope } from './auth.ts';
import { persistConversationToCloud, persistMessageToCloud } from './cloudSync.ts';
import { sendToUser } from './ws.ts';

const HKDF_INFO = Buffer.from('p2p-chats-e2ee-v1', 'utf8');
const HKDF_ZERO_SALT = Buffer.alloc(32);

function encryptWithEcdhNode(
  plaintext: string,
  privateKeyJwk: crypto.JsonWebKey,
  peerPublicKeyJwk: crypto.JsonWebKey
): { ciphertext: string; iv: string } {
  const priv = crypto.createPrivateKey({ key: privateKeyJwk, format: 'jwk' });
  const pub = crypto.createPublicKey({ key: peerPublicKeyJwk, format: 'jwk' });
  const sharedSecret = crypto.diffieHellman({ privateKey: priv, publicKey: pub });
  const aesKey = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, HKDF_ZERO_SALT, HKDF_INFO, 32));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: Buffer.concat([enc, tag]).toString('base64'),
    iv: iv.toString('base64'),
  };
}

function getOrCreateSelfConversationServer(userId: string): {
  conversationId: string;
  created: boolean;
} {
  const pair = `${userId}:${userId}`;
  const existing = db
    .prepare('SELECT id FROM conversations WHERE participant_pair_key = ?')
    .get(pair) as { id: string } | undefined;

  if (existing) {
    return { conversationId: existing.id, created: false };
  }

  const convId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO conversations (id, participant_pair_key, created_at, updated_at)
       VALUES (?, ?, ?, ?)`
    ).run(convId, pair, now, now);

    db.prepare(
      `INSERT INTO conversation_members (id, conversation_id, user_id, joined_at, last_read_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), convId, userId, now, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { conversationId: convId, created: true };
}

/**
 * Inserts a text note into the user's Saved Messages (self-chat), encrypted for
 * their registered public key + server recovery envelope, syncs to Cloud SQL,
 * and pushes a live WebSocket `message:new` event if the user is connected.
 */
export async function saveMessageToUserSelfChat(params: {
  userId: string;
  text: string;
}): Promise<string | null> {
  const cleanText = params.text.trim();
  if (!params.userId || !cleanText) return null;

  const userRow = db
    .prepare('SELECT id FROM profiles WHERE id = ?')
    .get(params.userId) as { id: string } | undefined;
  if (!userRow) return null;

  const selfConv = getOrCreateSelfConversationServer(params.userId);
  if (selfConv.created) {
    await persistConversationToCloud(selfConv.conversationId).catch(() => {});
  }

  const userPubRow = db
    .prepare('SELECT public_key_jwk FROM encryption_public_keys WHERE user_id = ?')
    .get(params.userId) as { public_key_jwk: string } | undefined;

  let ciphertext = '';
  let iv = '';
  let senderPublicKeyObj: Record<string, unknown> = {};

  if (userPubRow?.public_key_jwk) {
    try {
      const userPubJwk = JSON.parse(userPubRow.public_key_jwk) as crypto.JsonWebKey;
      const eph = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const ephPubJwk = eph.publicKey.export({ format: 'jwk' }) as crypto.JsonWebKey;
      const ephPrivJwk = eph.privateKey.export({ format: 'jwk' }) as crypto.JsonWebKey;
      const enc = encryptWithEcdhNode(cleanText, ephPrivJwk, userPubJwk);
      ciphertext = enc.ciphertext;
      iv = enc.iv;
      senderPublicKeyObj = ephPubJwk as Record<string, unknown>;
    } catch {
      ciphertext = '';
      iv = '';
      senderPublicKeyObj = {};
    }
  }

  const msgId = crypto.randomUUID();
  const now = new Date().toISOString();
  const convRow = db
    .prepare('SELECT COALESCE(disappearing_seconds, 0) AS disappearing_seconds FROM conversations WHERE id = ?')
    .get(selfConv.conversationId) as { disappearing_seconds: number } | undefined;
  const disSecs = Number(convRow?.disappearing_seconds || 0);
  const expiresAt = disSecs > 0 ? new Date(Date.now() + disSecs * 1000).toISOString() : null;

  db.prepare(
    `INSERT INTO messages (
      id, conversation_id, sender_id, ciphertext, iv, sender_public_key,
      message_type, delivered_at, read_at, expires_at, recovery_ciphertext, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'text', ?, ?, ?, ?, ?)`
  ).run(
    msgId,
    selfConv.conversationId,
    params.userId,
    ciphertext,
    iv,
    JSON.stringify(senderPublicKeyObj),
    now,
    now,
    expiresAt,
    encryptServerEnvelope(cleanText),
    now
  );

  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, selfConv.conversationId);
  await persistMessageToCloud(msgId).catch(() => {});

  sendToUser(params.userId, 'message:new', {
    id: msgId,
    conversationId: selfConv.conversationId,
    senderId: params.userId,
    ciphertext,
    iv,
    senderPublicKey: Object.keys(senderPublicKeyObj).length > 0 ? senderPublicKeyObj : null,
    encryptionVersion: 'ECDH-P256-AES-256-GCM-v1',
    messageType: 'text',
    replyToId: null,
    editedAt: null,
    deletedForEveryone: false,
    deliveredAt: now,
    readAt: now,
    expiresAt,
    createdAt: now,
    recoveredPlaintext: cleanText,
    reactions: [],
    attachment: null,
  });

  return msgId;
}
