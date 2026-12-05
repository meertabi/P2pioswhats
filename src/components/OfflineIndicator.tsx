import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-2rem)] px-4 py-2 rounded-xl bg-amber-900/95 text-amber-50 border border-amber-700 shadow-lg text-xs font-medium flex items-center gap-2 backdrop-blur-sm">
      <WifiOff className="w-3.5 h-3.5 text-amber-300 shrink-0" />
      <span>You are offline. Cached encrypted chats remain available — queued messages will auto-send on reconnect.</span>
    </div>
  );
}
