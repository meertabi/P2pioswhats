export const HORIZONTAL_EDGE_GUARD_PX = 24;

export type TouchGestureOwner = 'none' | 'chat-row' | 'tab-pager';

export const CHAT_ROW_SELECTOR = '[data-chat-row="true"]';
export const NO_TAB_SWIPE_SELECTOR =
  '[data-chat-row="true"], [data-no-tab-swipe="true"], button, a, input, textarea, select, label, [role="button"], [role="switch"]';

const activeGestureOwners = new Map<number, TouchGestureOwner>();

export function isWithinHorizontalEdgeGuard(clientX: number): boolean {
  if (typeof window === 'undefined') return false;
  const viewportWidth =
    window.innerWidth || document.documentElement?.clientWidth || 0;
  if (viewportWidth <= 0) return false;
  return (
    clientX <= HORIZONTAL_EDGE_GUARD_PX ||
    clientX >= viewportWidth - HORIZONTAL_EDGE_GUARD_PX
  );
}

export function getTouchGestureOwner(touchId: number): TouchGestureOwner {
  return activeGestureOwners.get(touchId) ?? 'none';
}

export function claimTouchGestureOwner(
  touchId: number,
  owner: Exclude<TouchGestureOwner, 'none'>
): boolean {
  const existing = activeGestureOwners.get(touchId);
  if (existing && existing !== owner) {
    return false;
  }
  activeGestureOwners.set(touchId, owner);
  return true;
}

export function releaseTouchGestureOwner(
  touchId: number,
  expectedOwner?: Exclude<TouchGestureOwner, 'none'>
): void {
  if (!expectedOwner || activeGestureOwners.get(touchId) === expectedOwner) {
    activeGestureOwners.delete(touchId);
  }
}

export function findTouchById(
  touchList: React.TouchList | TouchList,
  touchId: number
): React.Touch | Touch | null {
  for (let i = 0; i < touchList.length; i += 1) {
    const t = touchList[i];
    if (t && t.identifier === touchId) {
      return t;
    }
  }
  return null;
}
