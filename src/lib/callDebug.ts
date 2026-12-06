/**
 * Call Debugging Utility for P2P Voice Calls
 * Enabled when localStorage item 'p2p_call_debug' === '1'
 */

export function isCallDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem('p2p_call_debug') === '1';
  } catch {
    return false;
  }
}

export type CallDebugRole = 'caller' | 'callee' | 'system' | 'conn' | 'ice';

export function callLog(role: CallDebugRole, message: string, data?: unknown): void {
  if (!isCallDebugEnabled()) return;
  const time = new Date().toISOString().split('T')[1].slice(0, 12);
  const prefix = `[P2P Call Debug][${time}][${role.toUpperCase()}]`;
  if (data !== undefined) {
    console.log(prefix, message, data);
  } else {
    console.log(prefix, message);
  }
}

export function callError(role: CallDebugRole, message: string, err?: unknown): void {
  if (!isCallDebugEnabled()) return;
  const time = new Date().toISOString().split('T')[1].slice(0, 12);
  const prefix = `[P2P Call Debug][${time}][${role.toUpperCase()} ERROR]`;
  console.error(prefix, message, err);
}
