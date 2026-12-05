import { apiRequest } from './api.ts';
import type { EncryptedMessage } from '../types/index.ts';

export type RealtimeTransportMode = 'metered' | 'websocket';

export interface MeteredRealtimeTokenResponse {
  enabled: boolean;
  mode: RealtimeTransportMode;
  reason: string | null;
  wsUrl: string | null;
  token: string | null;
  expiresAt: string | null;
  channels: string[];
  conversationChannelMap: Record<string, string>;
}

export type MeteredRealtimeEventHandler = (
  event: string,
  data: Record<string, unknown>
) => void;

const DISALLOWED_ENVELOPE_KEYS = [
  'plaintext',
  'recoveryPlaintext',
  'recoveredPlaintext',
  'decryptedMeta',
  'privateKeyJwk',
  'password',
  'token',
];

function stripDisallowedFields(payload: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (DISALLOWED_ENVELOPE_KEYS.includes(k)) continue;
    clean[k] = v;
  }
  return clean;
}

/**
 * Optional secondary real-time client backed by Metered Realtime Messaging (wss://rms.metered.ca/v1).
 *
 * Security & Privacy guarantees:
 * - Strictly 1-to-1 channels scoped in a short-lived server-signed JWT (`POST /api/realtime/metered-token`).
 * - Never sends plaintext messages, attachment metadata plaintext, or private keys to Metered.
 * - Falls back automatically to the built-in authenticated `/ws` channel on disconnect, expiry,
 *   quota cutoff (>= 95%), or admin switch with zero page reload.
 */
export class MeteredRealtimeClient {
  private ws: WebSocket | null = null;
  private closed = false;
  private refreshTimer: number | null = null;
  private subscribedChannels = new Set<string>();
  private channelToConvMap = new Map<string, string>();
  private convToChannelMap = new Map<string, string>();
  private tokenExpiresAtMs = 0;

  private onEvent: MeteredRealtimeEventHandler;
  private onStateChange: (connected: boolean, fallbackReason: string | null) => void;

  constructor(options: {
    onEvent: MeteredRealtimeEventHandler;
    onStateChange: (connected: boolean, fallbackReason: string | null) => void;
  }) {
    this.onEvent = options.onEvent;
    this.onStateChange = options.onStateChange;
  }

  public isConnected(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  public async connect(): Promise<boolean> {
    if (this.closed) return false;
    this.clearTimers();

    try {
      const tokenRes = await apiRequest<MeteredRealtimeTokenResponse>(
        '/realtime/metered-token',
        { method: 'POST' }
      );

      if (this.closed) return false;

      if (!tokenRes.enabled || tokenRes.mode !== 'metered' || !tokenRes.wsUrl || !tokenRes.token) {
        this.disconnectSocketOnly();
        this.onStateChange(false, tokenRes.reason || 'Default WebSocket active.');
        return false;
      }

      this.convToChannelMap.clear();
      this.channelToConvMap.clear();
      for (const [convId, channel] of Object.entries(tokenRes.conversationChannelMap || {})) {
        this.convToChannelMap.set(convId, channel);
        this.channelToConvMap.set(channel, convId);
      }

      this.tokenExpiresAtMs = tokenRes.expiresAt ? Date.parse(tokenRes.expiresAt) : Date.now() + 1800_000;

      const ws = new WebSocket(`${tokenRes.wsUrl}?token=${encodeURIComponent(tokenRes.token)}`);
      this.ws = ws;

      return await new Promise<boolean>((resolve) => {
        let settled = false;
        const failTimeout = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            try {
              ws.close();
            } catch {
              // Ignore
            }
            this.onStateChange(false, 'Metered Realtime connection timed out.');
            resolve(false);
          }
        }, 6000);

        ws.onopen = () => {
          // Wait for `welcome` or immediately subscribe once socket opens
          window.clearTimeout(failTimeout);
          if (!settled) {
            settled = true;
            this.subscribeAuthorizedChannels();
            this.scheduleTokenRefresh();
            this.onStateChange(true, null);
            resolve(true);
          }
        };

        ws.onmessage = (evt) => {
          this.handleRawFrame(evt.data);
        };

        ws.onerror = () => {
          window.clearTimeout(failTimeout);
          if (!settled) {
            settled = true;
            this.disconnectSocketOnly();
            this.onStateChange(false, 'Metered Realtime socket error — using Default WebSocket.');
            resolve(false);
          }
        };

        ws.onclose = () => {
          window.clearTimeout(failTimeout);
          this.ws = null;
          this.subscribedChannels.clear();
          if (!settled) {
            settled = true;
            this.onStateChange(false, 'Metered Realtime closed — using Default WebSocket.');
            resolve(false);
          } else if (!this.closed) {
            this.onStateChange(false, 'Metered Realtime disconnected — using Default WebSocket.');
          }
        };
      });
    } catch {
      this.disconnectSocketOnly();
      this.onStateChange(false, 'Unable to initialize Metered Realtime — using Default WebSocket.');
      return false;
    }
  }

  public syncConversations(conversationIds: string[]): void {
    // Re-mint token if a newly started conversation isn't present in the current scoped JWT
    const hasMissing = conversationIds.some((id) => !this.convToChannelMap.has(id));
    if (hasMissing && !this.closed) {
      void this.connect();
    }
  }

  public publishTyping(conversationId: string, userId: string, isTyping: boolean): boolean {
    const channel = this.convToChannelMap.get(conversationId);
    if (!channel || !this.isConnected()) return false;
    return this.publishFrame(channel, {
      event: 'typing:update',
      data: { conversationId, userId, isTyping },
    });
  }

  public publishEncryptedMessage(msg: EncryptedMessage): boolean {
    const channel = this.convToChannelMap.get(msg.conversationId);
    if (!channel || !this.isConnected()) return false;
    // Enforce zero-plaintext rule strictly before sending over third-party Metered transport
    const encryptedEnvelope: Record<string, unknown> = {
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
      createdAt: msg.createdAt,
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
    };

    return this.publishFrame(channel, {
      event: 'message:new',
      data: stripDisallowedFields(encryptedEnvelope),
    });
  }

  public destroy(): void {
    this.closed = true;
    this.clearTimers();
    this.disconnectSocketOnly();
    this.convToChannelMap.clear();
    this.channelToConvMap.clear();
  }

  private publishFrame(channel: string, payload: { event: string; data: Record<string, unknown> }): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(
        JSON.stringify({
          type: 'publish',
          channel,
          data: payload,
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  private subscribeAuthorizedChannels(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    for (const channel of this.channelToConvMap.keys()) {
      if (this.subscribedChannels.has(channel)) continue;
      try {
        this.ws.send(JSON.stringify({ type: 'subscribe', channel }));
        this.subscribedChannels.add(channel);
      } catch {
        // Ignore transient write errors; socket close triggers fallback
      }
    }
  }

  private handleRawFrame(rawData: unknown): void {
    if (typeof rawData !== 'string') return;
    try {
      const frame = JSON.parse(rawData) as {
        type?: string;
        channel?: string;
        data?: { event?: string; data?: Record<string, unknown> };
      };

      if (frame.type === 'welcome') {
        this.subscribeAuthorizedChannels();
        return;
      }

      if (frame.type === 'error') {
        this.disconnectSocketOnly();
        this.onStateChange(false, 'Metered Realtime quota/auth cutoff — switched to Default WebSocket.');
        return;
      }

      if (
        (frame.type === 'message' || frame.type === 'publish' || frame.type === 'event') &&
        frame.channel &&
        this.channelToConvMap.has(frame.channel) &&
        frame.data &&
        typeof frame.data.event === 'string' &&
        frame.data.data &&
        typeof frame.data.data === 'object'
      ) {
        const mappedConvId = this.channelToConvMap.get(frame.channel)!;
        const safePayload = stripDisallowedFields(frame.data.data);
        // Reject spoofed conversation IDs across channels
        if (
          typeof safePayload.conversationId === 'string' &&
          safePayload.conversationId !== mappedConvId
        ) {
          return;
        }
        this.onEvent(frame.data.event, safePayload);
      }
    } catch {
      // Ignore malformed frames
    }
  }

  private scheduleTokenRefresh(): void {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    const msUntilRefresh = Math.max(60_000, this.tokenExpiresAtMs - Date.now() - 120_000);
    this.refreshTimer = window.setTimeout(() => {
      if (!this.closed) {
        void this.connect();
      }
    }, msUntilRefresh);
  }

  private clearTimers(): void {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private disconnectSocketOnly(): void {
    this.subscribedChannels.clear();
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
  }
}
