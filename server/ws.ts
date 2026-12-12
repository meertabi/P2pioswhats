import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { db } from './db.ts';
import { getPlatformConfig } from './config.ts';
import { isBlockedBetween, verifySessionToken, type SessionPayload } from './auth.ts';
import { persistCallLogToCloud, persistMessageToCloud } from './cloudSync.ts';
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

interface AuthedSocket extends WebSocket {
  userId?: string;
  isAlive?: boolean;
}

const VALID_CLIENT_WS_EVENTS = new Set(['typing:start', 'typing:stop', 'call:signal']);
const preVerifiedUpgradeMeta = new WeakMap<IncomingMessage, { payload: SessionPayload; ip: string }>();

function rejectWsUpgrade(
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

const userSockets = new Map<string, Set<AuthedSocket>>();
export const onlineUserIds = new Set<string>();

export function sendToUser(userId: string, event: string, data: unknown): void {
  const sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return;
  const payload = JSON.stringify({ event, data });
  for (const sock of sockets) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(payload);
    }
  }
}

export function isUserOnline(userId: string): boolean {
  return onlineUserIds.has(userId);
}

function broadcastPresence(userId: string, isOnline: boolean): void {
  const settings = db
    .prepare('SELECT show_online_status, show_last_seen FROM user_settings WHERE user_id = ?')
    .get(userId) as { show_online_status: number; show_last_seen: number } | undefined;

  const profile = db
    .prepare('SELECT last_seen_at FROM profiles WHERE id = ?')
    .get(userId) as { last_seen_at: string } | undefined;

  const peers = db
    .prepare(
      `SELECT DISTINCT cm2.user_id AS peer_id
       FROM conversation_members cm1
       JOIN conversation_members cm2
         ON cm1.conversation_id = cm2.conversation_id AND cm2.user_id <> cm1.user_id
       WHERE cm1.user_id = ?`
    )
    .all(userId) as { peer_id: string }[];

  const cfg = getPlatformConfig();
  const effectiveOnline =
    cfg.onlineStatusEnabled && settings?.show_online_status !== 0 ? isOnline : false;
  const effectiveLastSeen =
    cfg.lastSeenEnabled && settings?.show_last_seen !== 0 ? profile?.last_seen_at || null : null;

  for (const { peer_id } of peers) {
    if (isBlockedBetween(userId, peer_id)) continue;
    sendToUser(peer_id, 'presence:update', {
      userId,
      isOnline: effectiveOnline,
      lastSeenAt: effectiveLastSeen,
    });
  }
}

export function attachWebSocketServer(server: HttpServer): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 512 * 1024,
    perMessageDeflate: false,
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const rawUrl = req.url || '/';
      const ip = extractWsClientIp(req);
      const url = new URL(rawUrl, 'http://localhost');
      if (url.pathname !== '/ws') return;

      if (rawUrl.length > 4096) {
        strike(ip, 2);
        recordSecurityBlock('malformed', ip);
        rejectWsUpgrade(socket, '400 Bad Request');
        return;
      }

      const bannedSec = isBanned(ip);
      if (bannedSec > 0) {
        rejectWsUpgrade(socket, '429 Too Many Requests', `Retry-After: ${bannedSec}\r\n`);
        return;
      }

      if (isUnderAttack() && hasRecentStrikes(ip)) {
        recordSecurityBlock('wsRejected', ip);
        rejectWsUpgrade(socket, '429 Too Many Requests', 'Retry-After: 60\r\n');
        return;
      }

      const upgradeHit = wsUpgradeLimiter.take(`ip:${ip}`, isUnderAttack() ? 2 : 1);
      if (!upgradeHit.ok) {
        strike(ip, 1);
        recordSecurityBlock('wsRejected', ip);
        rejectWsUpgrade(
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
        rejectWsUpgrade(socket, '401 Unauthorized');
        return;
      }

      if (getOpenWsCount() >= MAX_OPEN_WS_CONNECTIONS) {
        recordSecurityBlock('wsRejected', ip);
        rejectWsUpgrade(socket, '503 Service Unavailable', 'Retry-After: 15\r\n');
        return;
      }

      preVerifiedUpgradeMeta.set(req, { payload, ip });
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } catch {
      socket.destroy();
    }
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const sock = client as AuthedSocket;
      if (sock.isAlive === false) {
        sock.terminate();
        continue;
      }
      sock.isAlive = false;
      sock.ping();
    }
  }, 30000);

  wss.on('close', () => clearInterval(heartbeat));

  wss.on('connection', (ws: AuthedSocket, req) => {
    incrementOpenWsCount();
    let countReleased = false;
    const releaseOpenCount = () => {
      if (!countReleased) {
        countReleased = true;
        decrementOpenWsCount();
      }
    };
    ws.once('close', releaseOpenCount);
    ws.on('error', () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });

    const meta = preVerifiedUpgradeMeta.get(req);
    const clientIp = meta?.ip || extractWsClientIp(req);
    let payload = meta?.payload || null;
    if (!payload) {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const token = url.searchParams.get('token');
      if (!token) {
        ws.close(4001, 'Authentication required');
        return;
      }
      payload = verifySessionToken(token);
      if (!payload) {
        ws.close(4001, 'Invalid session token');
        return;
      }
    }

    const device = db
      .prepare('SELECT id FROM user_devices WHERE id = ? AND user_id = ?')
      .get(payload.deviceId, payload.sub) as { id: string } | undefined;

    const profile = db
      .prepare('SELECT id, account_status FROM profiles WHERE id = ?')
      .get(payload.sub) as { id: string; account_status: string } | undefined;

    if (!device || !profile || profile.account_status !== 'active') {
      ws.close(4003, 'Account unavailable');
      return;
    }

    const userId = profile.id;
    ws.userId = userId;
    ws.isAlive = true;

    let set = userSockets.get(userId);
    if (!set) {
      set = new Set<AuthedSocket>();
      userSockets.set(userId, set);
    }
    while (set.size >= 8) {
      const oldest = set.values().next().value as AuthedSocket | undefined;
      if (!oldest) break;
      set.delete(oldest);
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
    set.add(ws);
    onlineUserIds.add(userId);

    const now = new Date().toISOString();
    db.prepare('UPDATE profiles SET last_seen_at = ? WHERE id = ?').run(now, userId);

    // Mark undelivered messages sent to this user as delivered
    const undelivered = db
      .prepare(
        `SELECT m.id, m.conversation_id, m.sender_id
         FROM messages m
         JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
         WHERE cm.user_id = ? AND m.sender_id <> ? AND m.delivered_at IS NULL AND m.deleted_for_everyone = 0`
      )
      .all(userId, userId) as { id: string; conversation_id: string; sender_id: string }[];

    if (undelivered.length > 0) {
      const upd = db.prepare('UPDATE messages SET delivered_at = ? WHERE id = ?');
      for (const msg of undelivered) {
        upd.run(now, msg.id);
        void persistMessageToCloud(msg.id).catch(() => {});
        sendToUser(msg.sender_id, 'message:delivered', {
          conversationId: msg.conversation_id,
          messageId: msg.id,
          deliveredAt: now,
        });
      }
    }

    broadcastPresence(userId, true);
    ws.send(JSON.stringify({ event: 'ws:ready', data: { userId, connectedAt: now } }));

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    // Per-socket message token bucket (capacity 120, refill 30/s) + invalid payload tracker
    let msgTokens = 120;
    let msgLastTs = Date.now();
    let exceedWindowStart = 0;
    let exceedCount = 0;
    let invalidCount = 0;

    ws.on('message', (raw) => {
      const nowTs = Date.now();
      const elapsedSec = Math.max(0, (nowTs - msgLastTs) / 1000);
      msgTokens = Math.min(120, msgTokens + elapsedSec * 30);
      msgLastTs = nowTs;

      if (msgTokens < 1) {
        if (nowTs - exceedWindowStart > 10_000) {
          exceedWindowStart = nowTs;
          exceedCount = 1;
        } else {
          exceedCount += 1;
        }
        if (exceedCount > 5) {
          strike(clientIp, 2);
          recordSecurityBlock('wsRejected', clientIp);
          try {
            ws.close(1008, 'Rate limit');
          } catch {
            // ignore
          }
        }
        return;
      }
      msgTokens -= 1;

      try {
        const msg = JSON.parse(raw.toString()) as {
          event?: unknown;
          data?: Record<string, unknown>;
        };
        if (
          !msg ||
          typeof msg !== 'object' ||
          typeof msg.event !== 'string' ||
          !VALID_CLIENT_WS_EVENTS.has(msg.event) ||
          !msg.data ||
          typeof msg.data !== 'object'
        ) {
          invalidCount += 1;
          if (invalidCount >= 20) {
            strike(clientIp, 2);
            recordSecurityBlock('wsRejected', clientIp);
            try {
              ws.close(1008, 'Invalid message');
            } catch {
              // ignore
            }
          }
          return;
        }

        if (msg.event === 'typing:start' || msg.event === 'typing:stop') {
          const cfg = getPlatformConfig();
          if (!cfg.typingIndicatorsEnabled || cfg.maintenanceMode || !cfg.messagingEnabled) {
            return;
          }
          const conversationId = String(msg.data.conversationId || '');
          if (!conversationId) return;

          const peer = db
            .prepare(
              `SELECT cm2.user_id AS peer_id
               FROM conversation_members cm1
               JOIN conversation_members cm2
                 ON cm1.conversation_id = cm2.conversation_id AND cm2.user_id <> cm1.user_id
               WHERE cm1.conversation_id = ? AND cm1.user_id = ?`
            )
            .get(conversationId, userId) as { peer_id: string } | undefined;

          if (!peer || isBlockedBetween(userId, peer.peer_id)) return;

          sendToUser(peer.peer_id, 'typing:update', {
            conversationId,
            userId,
            isTyping: msg.event === 'typing:start',
          });
        } else if (msg.event === 'call:signal') {
          const cfg = getPlatformConfig();
          if (!cfg.voiceCallsEnabled || cfg.maintenanceMode) {
            return;
          }
          const conversationId = String(msg.data.conversationId || '');
          const callId = String(msg.data.callId || '');
          const signalType = String(msg.data.signalType || '');
          const allowedSignals = new Set([
            'offer',
            'answer',
            'ice-candidate',
            'hangup',
            'reject',
            'busy',
            'ringing-ack',
          ]);
          if (!conversationId || !callId || !allowedSignals.has(signalType)) return;

          const peer = db
            .prepare(
              `SELECT cm2.user_id AS peer_id
               FROM conversation_members cm1
               JOIN conversation_members cm2
                 ON cm1.conversation_id = cm2.conversation_id AND cm2.user_id <> cm1.user_id
               WHERE cm1.conversation_id = ? AND cm1.user_id = ?`
            )
            .get(conversationId, userId) as { peer_id: string } | undefined;

          if (!peer || isBlockedBetween(userId, peer.peer_id)) return;

          const signalPayload =
            msg.data.payload && typeof msg.data.payload === 'object'
              ? (msg.data.payload as Record<string, unknown>)
              : {};

          if (signalType === 'offer' && signalPayload.sdp) {
            try {
              const callRow = db
                .prepare("SELECT id, caller_id, status FROM call_logs WHERE id = ? AND status IN ('ringing', 'accepted')")
                .get(callId) as { id: string; caller_id: string; status: string } | undefined;
              if (callRow && callRow.caller_id === userId) {
                const offerObj =
                  typeof signalPayload.sdp === 'object' && signalPayload.sdp !== null
                    ? signalPayload.sdp
                    : {
                        type: typeof signalPayload.type === 'string' ? signalPayload.type : 'offer',
                        sdp: String(signalPayload.sdp),
                      };
                db.prepare('UPDATE call_logs SET offer_sdp = ?, updated_at = ? WHERE id = ?').run(
                  JSON.stringify(offerObj),
                  new Date().toISOString(),
                  callId
                );
                void persistCallLogToCloud(callId).catch(() => {});
              }
            } catch {
              // Non-fatal
            }
          } else if (signalType === 'ice-candidate' && signalPayload.candidate) {
            try {
              const callRow = db
                .prepare(
                  "SELECT id, caller_id, callee_id, caller_ice_json, callee_ice_json FROM call_logs WHERE id = ? AND status IN ('ringing', 'accepted')"
                )
                .get(callId) as
                | {
                    id: string;
                    caller_id: string;
                    callee_id: string;
                    caller_ice_json: string | null;
                    callee_ice_json: string | null;
                  }
                | undefined;
              if (callRow && (callRow.caller_id === userId || callRow.callee_id === userId)) {
                const isCallerCand = callRow.caller_id === userId;
                const rawJson = isCallerCand ? callRow.caller_ice_json : callRow.callee_ice_json;
                let existingIce: unknown[] = [];
                if (rawJson) {
                  try {
                    const parsed = JSON.parse(rawJson);
                    if (Array.isArray(parsed)) existingIce = parsed;
                  } catch {
                    existingIce = [];
                  }
                }
                const candObj = signalPayload.candidate as {
                  candidate?: string;
                  sdpMid?: string;
                  sdpMLineIndex?: number;
                };
                const candKey = `${candObj.candidate || ''}|${candObj.sdpMid || ''}|${candObj.sdpMLineIndex ?? ''}`;
                const alreadyExists = existingIce.some((c) => {
                  const item = c as { candidate?: string; sdpMid?: string; sdpMLineIndex?: number };
                  return `${item.candidate || ''}|${item.sdpMid || ''}|${item.sdpMLineIndex ?? ''}` === candKey;
                });
                if (!alreadyExists && existingIce.length < 40) {
                  existingIce.push(signalPayload.candidate);
                  const col = isCallerCand ? 'caller_ice_json' : 'callee_ice_json';
                  db.prepare(`UPDATE call_logs SET ${col} = ?, updated_at = ? WHERE id = ?`).run(
                    JSON.stringify(existingIce),
                    new Date().toISOString(),
                    callId
                  );
                  void persistCallLogToCloud(callId).catch(() => {});
                }
              }
            } catch {
              // Non-fatal
            }
          }

          sendToUser(peer.peer_id, 'call:signal', {
            callId,
            conversationId,
            fromUserId: userId,
            signalType,
            payload: signalPayload,
          });
        }
      } catch {
        invalidCount += 1;
        if (invalidCount >= 20) {
          strike(clientIp, 2);
          recordSecurityBlock('wsRejected', clientIp);
          try {
            ws.close(1008, 'Invalid message');
          } catch {
            // ignore
          }
        }
      }
    });

    ws.on('close', () => {
      const currentSet = userSockets.get(userId);
      if (currentSet) {
        currentSet.delete(ws);
        if (currentSet.size === 0) {
          userSockets.delete(userId);
          onlineUserIds.delete(userId);
          const seenNow = new Date().toISOString();
          db.prepare('UPDATE profiles SET last_seen_at = ? WHERE id = ?').run(seenNow, userId);
          broadcastPresence(userId, false);
        }
      }
    });
  });
}
