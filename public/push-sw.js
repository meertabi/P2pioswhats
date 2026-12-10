/* Service Worker Push & Notification Handlers for p2p chats */
/* Uses mobile OS default notification/call sound (silent omitted/false + renotify: true) */

async function readPushSoundPreference() {
  try {
    const cache = await caches.open('p2p-push-prefs');
    const res = await cache.match('/p2p-push-prefs');
    if (!res) return true;
    const json = await res.json();
    return json && json.soundEnabled !== false;
  } catch {
    return true;
  }
}

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload = null;
  try {
    payload = event.data.json();
  } catch {
    try {
      payload = { type: 'message', body: event.data.text() };
    } catch {
      return;
    }
  }
  if (!payload || typeof payload !== 'object') return;

  event.waitUntil(
    (async () => {
      const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag : 'p2p-general';
      const type = payload.type || 'message';

      if (type === 'call_cancelled') {
        const existing = await self.registration.getNotifications({ tag });
        for (const n of existing) {
          n.close();
        }
        return;
      }

      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      const focusedVisibleClients = clientList.filter(
        (c) => c.visibilityState === 'visible' && c.focused
      );

      // When user is actively looking at the app, notify foreground window via postMessage as a WS backup
      if (type === 'incoming_call' && focusedVisibleClients.length > 0) {
        const callerName = payload.callerName || payload.title || 'Incoming voice call';
        const callerUsername = payload.callerUsername || null;
        const callerAvatarUrl =
          typeof payload.callerAvatarUrl === 'string' && payload.callerAvatarUrl.startsWith('/')
            ? payload.callerAvatarUrl
            : null;
        const callParams = new URLSearchParams();
        if (payload.callId) callParams.set('callId', payload.callId);
        callParams.set('callerName', callerName.slice(0, 60));
        if (callerUsername) callParams.set('callerUsername', String(callerUsername).slice(0, 40));
        if (callerAvatarUrl && callerAvatarUrl.length <= 180) callParams.set('callerAvatar', callerAvatarUrl);
        const callUrl = payload.callId
          ? `/chats/${payload.conversationId || ''}?${callParams.toString()}`
          : targetUrl;

        for (const client of focusedVisibleClients) {
          try {
            client.postMessage({
              type: 'p2p:incoming-call',
              callId: payload.callId || null,
              conversationId: payload.conversationId || null,
              callerName,
              callerUsername,
              callerAvatarUrl,
              callAction: 'open',
              url: callUrl,
            });
          } catch {
            // Ignore detached client
          }
        }
        return;
      }

      // When user is already viewing the exact conversation in focus, skip redundant OS banner
      if (type === 'message' && payload.conversationId && focusedVisibleClients.length > 0) {
        const viewingExactChat = focusedVisibleClients.some((c) => {
          try {
            const url = new URL(c.url);
            return (
              url.pathname === `/chats/${payload.conversationId}` ||
              url.pathname === '/chats'
            );
          } catch {
            return false;
          }
        });
        if (viewingExactChat) {
          return;
        }
      }

      const soundEnabled = await readPushSoundPreference();
      const targetUrl =
        typeof payload.url === 'string' && payload.url.startsWith('/')
          ? payload.url
          : payload.conversationId
            ? `/chats/${payload.conversationId}`
            : '/chats';

      if (type === 'incoming_call') {
        const callerName = payload.callerName || payload.title || 'Incoming voice call';
        const callerHandle = payload.callerUsername ? ` (@${payload.callerUsername})` : '';
        const callerIcon =
          typeof payload.callerAvatarUrl === 'string' && payload.callerAvatarUrl.startsWith('/')
            ? payload.callerAvatarUrl
            : '/pwa-192x192.png';
        const callParams = new URLSearchParams();
        if (payload.callId) callParams.set('callId', payload.callId);
        callParams.set('callerName', callerName.slice(0, 60));
        if (payload.callerUsername) callParams.set('callerUsername', String(payload.callerUsername).slice(0, 40));
        if (callerIcon !== '/pwa-192x192.png' && callerIcon.length <= 180) {
          callParams.set('callerAvatar', callerIcon);
        }
        const callUrl = payload.callId
          ? `/chats/${payload.conversationId || ''}?${callParams.toString()}`
          : targetUrl;
        await self.registration.showNotification(`${callerName}${callerHandle}`, {
          body: 'Incoming voice call · End-to-end encrypted audio',
          icon: callerIcon,
          badge: '/pwa-192x192.png',
          tag,
          renotify: true,
          requireInteraction: true,
          silent: !soundEnabled,
          ...(soundEnabled ? { vibrate: [400, 200, 400, 200, 400, 200, 400] } : {}),
          actions: [
            { action: 'answer', title: 'Accept' },
            { action: 'decline', title: 'Decline' },
          ],
          data: {
            type: 'incoming_call',
            callId: payload.callId || null,
            conversationId: payload.conversationId || null,
            callerName,
            callerUsername: payload.callerUsername || null,
            callerAvatarUrl: callerIcon !== '/pwa-192x192.png' ? callerIcon : null,
            url: callUrl,
          },
        });
        if (payload.callId) {
          await fetch(`/api/calls/${encodeURIComponent(payload.callId)}/ringing-ack`, {
            method: 'POST',
            credentials: 'include',
            headers: {
              'X-Requested-With': 'XMLHttpRequest',
            },
          }).catch(() => {});
        }
        return;
      }

      if (type === 'missed_call') {
        const callerName = payload.callerName || payload.title || 'p2p chats';
        await self.registration.showNotification(callerName, {
          body: payload.body || 'Missed voice call',
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag,
          renotify: false,
          requireInteraction: false,
          silent: !soundEnabled,
          data: {
            type: 'missed_call',
            callId: payload.callId || null,
            conversationId: payload.conversationId || null,
            url: targetUrl,
          },
        });
        return;
      }

      const title = payload.title || payload.senderName || 'p2p chats';
      const body = payload.body || 'New encrypted message';
      await self.registration.showNotification(title, {
        body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag,
        renotify: true,
        silent: !soundEnabled,
        ...(soundEnabled ? { vibrate: [140, 60, 140] } : {}),
        data: {
          type: 'message',
          conversationId: payload.conversationId || null,
          messageId: payload.messageId || null,
          url: targetUrl,
        },
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;

  const data = (event.notification && event.notification.data) || {};
  const conversationId = typeof data.conversationId === 'string' ? data.conversationId : null;
  const callId = typeof data.callId === 'string' ? data.callId : null;

  if (data.type === 'incoming_call' && callId && event.action === 'decline') {
    event.waitUntil(
      (async () => {
        await fetch(`/api/calls/${encodeURIComponent(callId)}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({ status: 'rejected' }),
        }).catch(() => {});

        const openClients = await self.clients
          .matchAll({ type: 'window', includeUncontrolled: true })
          .catch(() => []);
        for (const client of openClients) {
          try {
            client.postMessage({
              type: 'p2p:call-declined-from-sw',
              callId,
            });
          } catch {
            // Ignore detached client
          }
        }
      })()
    );
    return;
  }

  const baseTargetUrl =
    typeof data.url === 'string' && data.url.startsWith('/')
      ? data.url
      : conversationId
        ? `/chats/${conversationId}`
        : '/chats';

  let finalUrl = baseTargetUrl;
  const callAction =
    data.type === 'incoming_call'
      ? event.action === 'answer'
        ? 'answer'
        : 'open'
      : null;

  if (data.type === 'incoming_call' && callId) {
    const sep = baseTargetUrl.includes('?') ? '&' : '?';
    const hasCallId = baseTargetUrl.includes('callId=');
    finalUrl = hasCallId
      ? `${baseTargetUrl}&callAction=${callAction}`
      : `${baseTargetUrl}${sep}callId=${encodeURIComponent(callId)}&callAction=${callAction}`;
  }

  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of clientList) {
        if ('focus' in client) {
          try {
            await client.focus();
          } catch {
            // Some browsers reject focus() depending on window state; postMessage or openWindow below
          }
          try {
            if (data.type === 'incoming_call' && callId) {
              client.postMessage({
                type: 'p2p:incoming-call',
                callId,
                conversationId,
                callerName: data.callerName || null,
                callerUsername: data.callerUsername || null,
                callerAvatarUrl: data.callerAvatarUrl || null,
                callAction,
                url: finalUrl,
              });
            } else {
              client.postMessage({
                type: 'p2p:open-conversation',
                conversationId,
                notificationType: data.type || 'message',
                url: finalUrl,
              });
            }
            return;
          } catch {
            // Fall through to openWindow
          }
        }
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(finalUrl);
      }
    })()
  );
});
