import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  MailCheck,
  MailOpen,
  MoreHorizontal,
  Pin,
  PinOff,
} from 'lucide-react';
import {
  claimTouchGestureOwner,
  findTouchById,
  isWithinHorizontalEdgeGuard,
  releaseTouchGestureOwner,
} from '../lib/gestureGuard.ts';

export type ChatRowSwipeSide = 'none' | 'left' | 'right';

interface SwipeableChatRowProps {
  openSide: ChatRowSwipeSide;
  isArchived?: boolean;
  isPinned?: boolean;
  isUnread?: boolean;
  onSwipeSideChange: (side: ChatRowSwipeSide) => void;
  onOpenMore: () => void;
  onToggleArchive: () => void;
  onToggleUnread: () => void;
  onTogglePin: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}

const ACTION_PANEL_WIDTH = 148;
const OPEN_THRESHOLD = 48;
const AXIS_LOCK_DISTANCE_PX = 8;
const LONG_PRESS_MS = 460;

export function SwipeableChatRow({
  openSide,
  isArchived = false,
  isPinned = false,
  isUnread = false,
  onSwipeSideChange,
  onOpenMore,
  onToggleArchive,
  onToggleUnread,
  onTogglePin,
  onLongPress,
  disabled = false,
  children,
}: SwipeableChatRowProps) {
  const [dragOffset, setDragOffset] = useState(0);
  const [dragging, setDragging] = useState(false);

  const dragOffsetRef = useRef(0);
  const swallowClickTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{
    touchId: number;
    x: number;
    y: number;
    startTime: number;
    initialOffset: number;
    axis: 'none' | 'horizontal' | 'vertical' | 'ignored';
    longPressed: boolean;
  } | null>(null);
  const swallowNextClickRef = useRef(false);

  const updateDragOffset = (next: number) => {
    dragOffsetRef.current = next;
    setDragOffset(next);
  };

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const triggerSwallowClick = () => {
    swallowNextClickRef.current = true;
    if (swallowClickTimerRef.current !== null) {
      window.clearTimeout(swallowClickTimerRef.current);
    }
    swallowClickTimerRef.current = window.setTimeout(() => {
      swallowNextClickRef.current = false;
      swallowClickTimerRef.current = null;
    }, 280);
  };

  useEffect(() => {
    const target =
      openSide === 'right'
        ? -ACTION_PANEL_WIDTH
        : openSide === 'left'
          ? ACTION_PANEL_WIDTH
          : 0;
    dragOffsetRef.current = target;
    setDragOffset(target);
  }, [openSide]);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
      if (swallowClickTimerRef.current !== null) {
        window.clearTimeout(swallowClickTimerRef.current);
        swallowClickTimerRef.current = null;
      }
      if (touchStartRef.current) {
        releaseTouchGestureOwner(touchStartRef.current.touchId, 'chat-row');
        touchStartRef.current = null;
      }
    };
  }, []);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();

    if (disabled || e.touches.length !== 1) return;
    const t = e.touches[0];

    if (isWithinHorizontalEdgeGuard(t.clientX)) {
      touchStartRef.current = null;
      return;
    }

    const initialOffset =
      openSide === 'right'
        ? -ACTION_PANEL_WIDTH
        : openSide === 'left'
          ? ACTION_PANEL_WIDTH
          : 0;

    claimTouchGestureOwner(t.identifier, 'chat-row');
    touchStartRef.current = {
      touchId: t.identifier,
      x: t.clientX,
      y: t.clientY,
      startTime: Date.now(),
      initialOffset,
      axis: 'none',
      longPressed: false,
    };

    clearLongPressTimer();
    if (onLongPress && openSide === 'none') {
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        if (touchStartRef.current && touchStartRef.current.axis === 'none') {
          touchStartRef.current.longPressed = true;
          touchStartRef.current.axis = 'ignored';
          triggerSwallowClick();
          onLongPress();
        }
      }, LONG_PRESS_MS);
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const start = touchStartRef.current;
    if (!start || disabled) return;

    const t = findTouchById(e.touches, start.touchId);
    if (!t) return;

    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
      clearLongPressTimer();
    }

    if (start.axis === 'none') {
      if (
        Math.abs(dy) >= AXIS_LOCK_DISTANCE_PX &&
        Math.abs(dy) >= Math.abs(dx)
      ) {
        start.axis = 'vertical';
        return;
      }
      if (
        Math.abs(dx) >= AXIS_LOCK_DISTANCE_PX &&
        Math.abs(dx) > Math.abs(dy)
      ) {
        start.axis = 'horizontal';
        setDragging(true);
      }
    }

    if (start.axis === 'horizontal') {
      const next = Math.min(
        ACTION_PANEL_WIDTH + 18,
        Math.max(-ACTION_PANEL_WIDTH - 18, start.initialOffset + dx)
      );
      updateDragOffset(next);
    }
  };

  const finishGesture = (
    e: React.TouchEvent<HTMLDivElement>,
    cancelled: boolean
  ) => {
    e.stopPropagation();
    clearLongPressTimer();
    const start = touchStartRef.current;
    touchStartRef.current = null;

    if (start) {
      releaseTouchGestureOwner(start.touchId, 'chat-row');
    }

    if (!start || start.axis !== 'horizontal') {
      setDragging(false);
      return;
    }

    setDragging(false);

    if (cancelled) {
      const fallback =
        openSide === 'right'
          ? -ACTION_PANEL_WIDTH
          : openSide === 'left'
            ? ACTION_PANEL_WIDTH
            : 0;
      updateDragOffset(fallback);
      return;
    }

    const changed = findTouchById(e.changedTouches, start.touchId);
    const dx = changed ? changed.clientX - start.x : 0;
    const elapsed = Math.max(1, Date.now() - start.startTime);
    const isQuickLeftFlick = elapsed < 240 && dx < -34;
    const isQuickRightFlick = elapsed < 240 && dx > 34;

    const currentOffset = dragOffsetRef.current;
    let nextSide: ChatRowSwipeSide = 'none';

    if (start.initialOffset === 0) {
      if (currentOffset <= -OPEN_THRESHOLD || isQuickLeftFlick) {
        nextSide = 'right';
      } else if (currentOffset >= OPEN_THRESHOLD || isQuickRightFlick) {
        nextSide = 'left';
      }
    } else if (start.initialOffset < 0) {
      // Currently showing right tray (More / Archive)
      if (!isQuickRightFlick && currentOffset <= -OPEN_THRESHOLD) {
        nextSide = 'right';
      } else {
        nextSide = 'none';
      }
    } else {
      // Currently showing left tray (Unread / Pin)
      if (!isQuickLeftFlick && currentOffset >= OPEN_THRESHOLD) {
        nextSide = 'left';
      } else {
        nextSide = 'none';
      }
    }

    triggerSwallowClick();

    if (nextSide === 'right') {
      updateDragOffset(-ACTION_PANEL_WIDTH);
    } else if (nextSide === 'left') {
      updateDragOffset(ACTION_PANEL_WIDTH);
    } else {
      updateDragOffset(0);
    }
    onSwipeSideChange(nextSide);
  };

  const handleCaptureClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (swallowNextClickRef.current) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (openSide !== 'none') {
      e.preventDefault();
      e.stopPropagation();
      onSwipeSideChange('none');
    }
  };

  const leftRevealed = dragging ? dragOffset > 4 : openSide === 'left';
  const rightRevealed = dragging ? dragOffset < -4 : openSide === 'right';

  return (
    <div
      data-chat-row="true"
      className="relative overflow-hidden select-none overscroll-x-none"
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onTouchCancel={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        if (disabled || !onLongPress) return;
        e.preventDefault();
        e.stopPropagation();
        onSwipeSideChange('none');
        onLongPress();
      }}
    >
      {/* Revealed action tray on the LEFT (Right Swipe -> Unread/Read + Pin/Unpin) */}
      <div
        aria-hidden={!leftRevealed}
        className={`absolute inset-y-0 left-0 flex items-stretch transition-opacity duration-150 ${
          leftRevealed
            ? 'opacity-100 pointer-events-auto'
            : 'opacity-0 pointer-events-none'
        }`}
        style={{ width: `${ACTION_PANEL_WIDTH}px` }}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSwipeSideChange('none');
            onToggleUnread();
          }}
          className="flex-1 bg-[#21C063] hover:bg-[#1bb059] text-white flex flex-col items-center justify-center gap-1 text-[11px] font-semibold min-h-[44px]"
          aria-label={isUnread ? 'Mark as read' : 'Mark as unread'}
        >
          {isUnread ? (
            <MailCheck className="w-5 h-5" />
          ) : (
            <MailOpen className="w-5 h-5" />
          )}
          <span>{isUnread ? 'Read' : 'Unread'}</span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSwipeSideChange('none');
            onTogglePin();
          }}
          className={`flex-1 ${
            isPinned
              ? 'bg-[#636366] hover:bg-[#525255]'
              : 'bg-[#FF9F0A] hover:bg-[#eb9106]'
          } text-white flex flex-col items-center justify-center gap-1 text-[11px] font-semibold min-h-[44px]`}
          aria-label={isPinned ? 'Unpin chat' : 'Pin chat'}
        >
          {isPinned ? <PinOff className="w-5 h-5" /> : <Pin className="w-5 h-5" />}
          <span>{isPinned ? 'Unpin' : 'Pin'}</span>
        </button>
      </div>

      {/* Revealed action tray on the RIGHT (Left Swipe -> More + Archive) */}
      <div
        aria-hidden={!rightRevealed}
        className={`absolute inset-y-0 right-0 flex items-stretch transition-opacity duration-150 ${
          rightRevealed
            ? 'opacity-100 pointer-events-auto'
            : 'opacity-0 pointer-events-none'
        }`}
        style={{ width: `${ACTION_PANEL_WIDTH}px` }}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSwipeSideChange('none');
            onOpenMore();
          }}
          className="flex-1 bg-[#48484A] dark:bg-[#3A3A3C] hover:bg-[#3f3f41] text-white flex flex-col items-center justify-center gap-1 text-[11px] font-medium min-h-[44px]"
          aria-label="More chat options"
        >
          <MoreHorizontal className="w-5 h-5" />
          <span>More</span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSwipeSideChange('none');
            onToggleArchive();
          }}
          className="flex-1 bg-[#21C063] hover:bg-[#1bb059] text-white flex flex-col items-center justify-center gap-1 text-[11px] font-semibold min-h-[44px]"
          aria-label={isArchived ? 'Unarchive chat' : 'Archive chat'}
        >
          {isArchived ? (
            <ArchiveRestore className="w-5 h-5" />
          ) : (
            <Archive className="w-5 h-5" />
          )}
          <span>{isArchived ? 'Unarchive' : 'Archive'}</span>
        </button>
      </div>

      {/* Foreground row */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={(e) => finishGesture(e, false)}
        onTouchCancel={(e) => finishGesture(e, true)}
        onClickCapture={handleCaptureClick}
        style={{
          transform: `translateX(${dragOffset}px)`,
          transition: dragging
            ? 'none'
            : 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
          touchAction: 'pan-y',
        }}
        className="relative z-10 bg-white dark:bg-black"
      >
        {children}
      </div>
    </div>
  );
}
