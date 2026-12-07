import React, { useRef, useState } from 'react';
import { LayoutGroup, motion } from 'motion/react';
import { BookOpen, MessageCircle, Phone, User as UserIcon } from 'lucide-react';
import { Avatar } from './Avatar.tsx';

export type SidebarTabId = 'chats' | 'calls' | 'translate' | 'you';

interface LiquidGlassDockProps {
  activeTab: SidebarTabId;
  onSelectTab: (tab: SidebarTabId) => void;
  unreadChatsCount: number;
  missedCallsCount: number;
  userDisplayName: string;
  userAvatarUrl?: string | null;
}

const TABS: { id: SidebarTabId; label: string }[] = [
  { id: 'translate', label: 'Translate' },
  { id: 'calls', label: 'Calls' },
  { id: 'chats', label: 'Chats' },
  { id: 'you', label: 'You' },
];

export function LiquidGlassDock({
  activeTab,
  onSelectTab,
  unreadChatsCount,
  missedCallsCount,
  userDisplayName,
  userAvatarUrl,
}: LiquidGlassDockProps) {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [scrubTab, setScrubTab] = useState<SidebarTabId | null>(null);
  const pointerDownPosRef = useRef<{ x: number; moved: boolean; pointerId: number } | null>(null);

  const visualActive = scrubTab || activeTab;

  const resolveTabAtX = (clientX: number): SidebarTabId | null => {
    const el = dockRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const rel = Math.max(0, Math.min(0.9999, (clientX - rect.left) / rect.width));
    const idx = Math.min(TABS.length - 1, Math.floor(rel * TABS.length));
    return TABS[idx]?.id ?? null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    // Do NOT capture pointer on initial down — capturing on parent div retargets
    // desktop mouse clicks away from child tab buttons and breaks tab switching.
    pointerDownPosRef.current = { x: e.clientX, moved: false, pointerId: e.pointerId };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDownPosRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    if (!start.moved && Math.abs(e.clientX - start.x) > 12) {
      start.moved = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore pointer capture restriction
      }
    }
    if (start.moved) {
      const hovered = resolveTabAtX(e.clientX);
      if (hovered && hovered !== scrubTab) {
        setScrubTab(hovered);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    if (start?.moved) {
      const target = scrubTab || resolveTabAtX(e.clientX);
      setScrubTab(null);
      if (target && target !== activeTab) {
        onSelectTab(target);
      }
      return;
    }
    setScrubTab(null);
  };

  const handlePointerCancel = () => {
    pointerDownPosRef.current = null;
    setScrubTab(null);
  };

  return (
    <div
      data-no-tab-swipe="true"
      className="pointer-events-none px-3 pb-[max(0.55rem,env(safe-area-inset-bottom))] pt-1.5 flex justify-center z-20"
    >
      <LayoutGroup id="ios-liquid-glass-dock">
        <div
          ref={dockRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          role="tablist"
          aria-label="Primary navigation"
          className="pointer-events-auto ios-glass-pill w-full max-w-[392px] h-[56px] p-1 rounded-full grid grid-cols-4 items-stretch select-none touch-none"
        >
          {TABS.map((tab) => {
            const isActive = visualActive === tab.id;
            const badgeCount =
              tab.id === 'chats'
                ? unreadChatsCount
                : tab.id === 'calls'
                  ? missedCallsCount
                  : 0;

            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelectTab(tab.id)}
                className="relative flex flex-col items-center justify-center rounded-full min-h-[44px] focus:outline-none group"
              >
                {isActive && (
                  <motion.div
                    layoutId="liquid-glass-active-lens"
                    transition={{
                      type: 'spring',
                      stiffness: 460,
                      damping: 33,
                      mass: 0.72,
                    }}
                    className="absolute inset-0 rounded-full bg-black/[0.065] dark:bg-white/[0.15] border border-black/[0.06] dark:border-white/[0.2] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]"
                  />
                )}

                <span className="relative z-10 flex flex-col items-center justify-center gap-0.5 transition-transform duration-150 group-active:scale-92">
                  <span className="relative inline-flex items-center justify-center">
                    {tab.id === 'chats' && (
                      <MessageCircle
                        className={`w-[21px] h-[21px] transition-colors ${
                          isActive
                            ? 'text-[#1DA855] dark:text-[#25D366] fill-[#1DA855]/15 dark:fill-[#25D366]/20'
                            : 'text-slate-600 dark:text-zinc-300'
                        }`}
                        strokeWidth={isActive ? 2.35 : 1.9}
                      />
                    )}
                    {tab.id === 'calls' && (
                      <Phone
                        className={`w-[20px] h-[20px] transition-colors ${
                          isActive
                            ? 'text-[#1DA855] dark:text-[#25D366] fill-[#1DA855]/15 dark:fill-[#25D366]/20'
                            : 'text-slate-600 dark:text-zinc-300'
                        }`}
                        strokeWidth={isActive ? 2.35 : 1.9}
                      />
                    )}
                    {tab.id === 'translate' && (
                      <BookOpen
                        className={`w-[20px] h-[20px] transition-colors ${
                          isActive
                            ? 'text-[#1DA855] dark:text-[#25D366]'
                            : 'text-slate-600 dark:text-zinc-300'
                        }`}
                        strokeWidth={isActive ? 2.35 : 1.9}
                      />
                    )}
                    {tab.id === 'you' && (
                      <span
                        className={`inline-flex items-center justify-center rounded-full transition-all ${
                          userAvatarUrl
                            ? isActive
                              ? 'ring-[1.75px] ring-[#1DA855] dark:ring-[#25D366]'
                              : 'ring-1 ring-black/15 dark:ring-white/25 opacity-90'
                            : ''
                        }`}
                      >
                        {userAvatarUrl ? (
                          <Avatar
                            src={userAvatarUrl}
                            name={userDisplayName}
                            size="2xs"
                            hideBorder
                          />
                        ) : (
                          <UserIcon
                            className={`w-[20px] h-[20px] ${
                              isActive
                                ? 'text-[#1DA855] dark:text-[#25D366]'
                                : 'text-slate-600 dark:text-zinc-300'
                            }`}
                            strokeWidth={isActive ? 2.35 : 1.9}
                          />
                        )}
                      </span>
                    )}

                    {badgeCount > 0 && (
                      <span
                        className={`absolute -top-1.5 -right-2.5 min-w-[17px] h-[17px] px-1 rounded-full text-[10px] font-mono font-bold text-white flex items-center justify-center shadow-xs ${
                          tab.id === 'calls' ? 'bg-[#FF3B30]' : 'bg-[#21C063]'
                        }`}
                      >
                        {badgeCount > 99 ? '99+' : badgeCount}
                      </span>
                    )}
                  </span>

                  <span
                    className={`text-[10.5px] leading-none tracking-tight transition-colors ${
                      isActive
                        ? 'font-semibold text-[#1DA855] dark:text-[#25D366]'
                        : 'font-medium text-slate-600 dark:text-zinc-300'
                    }`}
                  >
                    {tab.label}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </LayoutGroup>
    </div>
  );
}
