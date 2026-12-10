import React, { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api.ts';
import { playBuddySfx } from '../lib/buddySfx.ts';
import { useCalls } from '../context/CallContext.tsx';
import {
  incrementBuddyPetCount,
  saveBuddyPositionRatio,
  useBuddyPrefs,
  type BuddyAnimationFrequency,
} from '../lib/p2pBuddyPrefs.ts';
import {
  DEFAULT_BUDDY_POSE,
  subscribeBuddyEmotion,
  type BadgeMode,
  type BuddyEmotion,
  type BuddyMateHandle,
  type BuddyPose,
  type FaceExpression,
} from '../types/buddy.ts';

const LazyChitandaGlbMate = lazy(() => import('./ChitandaGlbMate.tsx'));

class GlbErrorBoundary extends Component<
  { onError: () => void; children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

type BehaviorState =
  | 'idle'
  | 'walk'
  | 'run'
  | 'approachComposer'
  | 'climb'
  | 'ledgeSit'
  | 'hopDown'
  | 'sit'
  | 'yawn'
  | 'sleep'
  | 'wave'
  | 'jump'
  | 'curious'
  | 'edgePeek'
  | 'pet'
  | 'drag'
  | 'excited'
  | 'secret'
  | 'emotion';

type BuddyMood = 'curious' | 'happy' | 'bored' | 'sleepy' | 'affectionate';

interface FloatingParticle {
  id: number;
  text: string;
  offsetX: number;
}

function getTimePeriod(): 'morning' | 'day' | 'night' {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return 'morning';
  if (hr >= 12 && hr < 21) return 'day';
  return 'night';
}

function getViewportBounds(spriteW: number, spriteH: number) {
  const vv = window.visualViewport;
  const vw = vv ? vv.width : window.innerWidth;
  const vh = vv ? vv.height : window.innerHeight;
  const offsetTop = vv ? vv.offsetTop : 0;
  const offsetLeft = vv ? vv.offsetLeft : 0;
  const minX = offsetLeft + 4;
  const maxX = Math.max(minX + 8, offsetLeft + vw - spriteW - 4);
  const minY = offsetTop + 56;
  const maxY = Math.max(minY + 12, offsetTop + vh - spriteH - 12);
  return { vw, vh, offsetLeft, offsetTop, minX, maxX, minY, maxY };
}

function freqFactor(freq: BuddyAnimationFrequency): number {
  if (freq === 'low') return 0.45;
  if (freq === 'lively') return 1.45;
  return 1;
}

function mapEmotionToVisual(emotion: BuddyEmotion): {
  expression: FaceExpression;
  badge: BadgeMode;
  particle: string;
} {
  switch (emotion) {
    case 'love':
      return { expression: 'love', badge: 'heart', particle: '♥' };
    case 'flirt':
      return { expression: 'flirt', badge: 'heart', particle: '💕' };
    case 'blush':
      return { expression: 'blush', badge: 'blush', particle: '✨' };
    case 'sad':
      return { expression: 'sad', badge: 'tear', particle: '💧' };
    case 'cry':
      return { expression: 'cry', badge: 'tear', particle: '💧' };
    case 'angry':
      return { expression: 'angry', badge: 'angry', particle: '💢' };
    case 'pout':
      return { expression: 'pout', badge: 'angry', particle: '😤' };
    case 'excited':
      return { expression: 'excited', badge: 'music', particle: '★' };
    case 'sleepy':
      return { expression: 'yawn', badge: 'zzz', particle: 'Zzz' };
    case 'curious':
      return { expression: 'curious', badge: 'question', particle: '?' };
    case 'happy':
    default:
      return { expression: 'happy', badge: 'sparks', particle: '✨' };
  }
}

interface P2PBuddyChitandaProps {
  adminEnabled: boolean;
  suspended?: boolean;
}

export function P2PBuddyChitanda({ adminEnabled, suspended = false }: P2PBuddyChitandaProps) {
  const { activeCall } = useCalls();
  const prefs = useBuddyPrefs();
  const isCallActive = Boolean(activeCall);
  const isMounted = adminEnabled && prefs.enabled && !prefs.hidden && !isCallActive;
  const isVisible = isMounted && !suspended;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const glb3DRef = useRef<BuddyMateHandle | null>(null);
  const [glbStatus, setGlbStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  const [speech, setSpeech] = useState<string | null>(null);
  const [particles, setParticles] = useState<FloatingParticle[]>([]);
  const [isLedgeSitting, setIsLedgeSitting] = useState(false);
  const [mood, setMood] = useState<BuddyMood>(() =>
    getTimePeriod() === 'night' ? 'sleepy' : 'affectionate'
  );
  const [miniGame, setMiniGame] = useState<{
    active: boolean;
    score: number;
    secondsLeft: number;
  }>({ active: false, score: 0, secondsLeft: 0 });

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const miniGameRef = useRef(miniGame);
  miniGameRef.current = miniGame;

  const simRef = useRef({
    x: 0,
    y: 0,
    targetX: 0,
    targetY: 0,
    vx: 0,
    vy: 0,
    spriteW: 120,
    spriteH: 156,
    behavior: 'wave' as BehaviorState,
    stateUntil: 0,
    gaitPhase: 0,
    turnPauseUntil: 0,
    facing: 1 as 1 | -1,

    activeEmotion: 'love' as BuddyEmotion,
    emotionUntil: 0,

    squashX: 1,
    squashY: 1,
    headTiltDeg: 0,
    smoothYaw: 0,
    yawVel: 0,
    smoothPupilX: 0,
    smoothPupilY: 0,
    winkUntil: 0,
    dragStartedAt: 0,
    dragVx: 0,
    dragVy: 0,

    falling: false,
    fallTargetY: 0,

    nextBlinkAt: 0,
    blinkUntil: 0,
    idlePoseIndex: 0,
    nextIdleVariantAt: 0,

    composerFocused: false,
    lastKeyAt: 0,
    keyTimestamps: [] as number[],
    caretApproxX: 0,
    perchX: 0,
    perchY: 0,
    climbStartX: 0,
    climbStartY: 0,
    climbStartedAt: 0,
    ledgeSatAt: 0,
    excitedFlashUntil: 0,

    peekSide: 'right' as 'left' | 'right',

    pointerX: -9999,
    pointerY: -9999,
    pointerMovedAt: 0,
    lastInteractionAt: Date.now(),
    lastSpeechAt: 0,
    lastCursorApproachAt: 0,
    lastAttentionAt: 0,
    rapidTapCount: 0,
    lastTapAt: 0,
    dragTiltDeg: 0,
    initialized: false,
    reducedMotion: false,
  });

  const dragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    startSpriteX: number;
    startSpriteY: number;
    lastClientX: number;
    movedDistance: number;
    headZone: boolean;
    headRubDistance: number;
    headLastDx: number;
    headDirChanges: number;
    petTriggered: boolean;
    longPressTimer: number | null;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    startSpriteX: 0,
    startSpriteY: 0,
    lastClientX: 0,
    movedDistance: 0,
    headZone: false,
    headRubDistance: 0,
    headLastDx: 0,
    headDirChanges: 0,
    petTriggered: false,
    longPressTimer: null,
  });

  const speechTimerRef = useRef<number | null>(null);
  const particleIdRef = useRef(1);
  const aiAbortRef = useRef<AbortController | null>(null);
  const lastAiReqAtRef = useRef(0);
  const aiCooldownUntilRef = useRef(0);
  const greetedOnceRef = useRef(false);

  const showBubble = useCallback((text: string, durationMs = 3400) => {
    const clean = text.trim();
    if (!clean) return;
    setSpeech(clean);
    simRef.current.lastSpeechAt = Date.now();
    if (speechTimerRef.current !== null) {
      window.clearTimeout(speechTimerRef.current);
    }
    speechTimerRef.current = window.setTimeout(() => {
      setSpeech(null);
      speechTimerRef.current = null;
    }, durationMs);
  }, []);

  const spawnParticle = useCallback((symbol: string) => {
    const id = particleIdRef.current++;
    const offsetX = Math.round((Math.random() - 0.5) * 44);
    setParticles((prev) => [...prev.slice(-4), { id, text: symbol, offsetX }]);
    window.setTimeout(() => {
      setParticles((prev) => prev.filter((p) => p.id !== id));
    }, 1150);
  }, []);

  const setBehaviorState = useCallback((next: BehaviorState, durationMs: number) => {
    const s = simRef.current;
    const prev = s.behavior;
    s.behavior = next;
    s.stateUntil = Date.now() + durationMs;
    if ((prev === 'ledgeSit') !== (next === 'ledgeSit')) {
      setIsLedgeSitting(next === 'ledgeSit');
    }
  }, []);

  const triggerSmartCompanionReaction = useCallback(
    async (
      trigger: 'greet' | 'pet' | 'tap' | 'doubleTap' | 'rapidTap' | 'idle_attention',
      petCountSnapshot?: number
    ) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (now < aiCooldownUntilRef.current) return;
      if (trigger !== 'greet' && now - lastAiReqAtRef.current < 18000) return;
      lastAiReqAtRef.current = now;

      aiAbortRef.current?.abort();
      const ctrl = new AbortController();
      aiAbortRef.current = ctrl;

      try {
        const res = await apiRequest<{ line: string; emotion: BuddyEmotion }>('/buddy/react', {
          method: 'POST',
          signal: ctrl.signal,
          body: JSON.stringify({
            trigger,
            period: getTimePeriod(),
            petCount: petCountSnapshot ?? prefsRef.current.petCount,
          }),
        });
        if (!res?.line) return;
        const emotion = res.emotion || 'love';
        const vis = mapEmotionToVisual(emotion);
        simRef.current.activeEmotion = emotion;
        simRef.current.emotionUntil = Date.now() + 4200;
        if (
          simRef.current.behavior !== 'drag' &&
          simRef.current.behavior !== 'ledgeSit' &&
          simRef.current.behavior !== 'walk' &&
          simRef.current.behavior !== 'run'
        ) {
          setBehaviorState('emotion', 3200);
        }
        showBubble(res.line, 3800);
        spawnParticle(vis.particle);
      } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (msg.includes('quota') || msg.includes('resting') || msg.includes('429') || msg.includes('too many')) {
          aiCooldownUntilRef.current = Date.now() + 90_000;
        }
      }
    },
    [setBehaviorState, showBubble, spawnParticle]
  );

  // Listen to live chat / emotion events (dispatched when Miko replies in P2P Chat)
  useEffect(() => {
    if (!isVisible) return;
    return subscribeBuddyEmotion((detail) => {
      const s = simRef.current;
      s.activeEmotion = detail.emotion;
      s.emotionUntil = Date.now() + (detail.durationMs || 4800);
      s.lastInteractionAt = Date.now();
      const vis = mapEmotionToVisual(detail.emotion);
      if (detail.emotion === 'sad' || detail.emotion === 'cry') {
        setMood('bored');
      } else if (detail.emotion === 'sleepy') {
        setMood('sleepy');
      } else {
        setMood('affectionate');
      }
      if (s.behavior !== 'drag' && s.behavior !== 'ledgeSit') {
        setBehaviorState('emotion', detail.durationMs || 4200);
      }
      if (detail.bubble) {
        showBubble(detail.bubble, 4400);
      }
      spawnParticle(vis.particle);
    });
  }, [isVisible, setBehaviorState, showBubble, spawnParticle]);

  const composerGeoCacheRef = useRef<{
    geo: {
      barRect: DOMRect;
      inputRect: DOMRect;
      perchX: number;
      perchY: number;
      caretX: number;
    } | null;
    at: number;
  }>({ geo: null, at: 0 });

  const getComposerGeometry = useCallback((forceRefresh = false) => {
    const now = Date.now();
    if (!forceRefresh && now - composerGeoCacheRef.current.at < 250) {
      return composerGeoCacheRef.current.geo;
    }
    const bar = document.querySelector('[data-buddy-composer-bar="true"]') as HTMLElement | null;
    const input = document.querySelector('[data-buddy-composer="true"]') as
      | HTMLTextAreaElement
      | HTMLInputElement
      | null;
    if (!bar || !input) {
      composerGeoCacheRef.current = { geo: null, at: now };
      return null;
    }
    const barRect = bar.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    if (barRect.width < 120 || barRect.height < 20) {
      composerGeoCacheRef.current = { geo: null, at: now };
      return null;
    }

    const s = simRef.current;
    const seatYInContainer = 0.74 * s.spriteH;
    const perchY = Math.max(52, barRect.top - seatYInContainer + 2);
    const safeMinX = Math.max(barRect.left + 96, inputRect.left + 32);
    const safeMaxX = Math.max(safeMinX + 4, inputRect.right - s.spriteW * 0.85);
    const perchX = Math.max(
      barRect.left + 12,
      Math.min(barRect.right - s.spriteW - 60, safeMaxX)
    );

    const charLen = input.value ? input.value.length : 0;
    const caretX = Math.min(inputRect.right - 20, inputRect.left + 16 + charLen * 7.1);

    const geo = { barRect, inputRect, perchX, perchY, caretX };
    composerGeoCacheRef.current = { geo, at: now };
    return geo;
  }, []);

  useEffect(() => {
    const updateMetrics = () => {
      const s = simRef.current;
      const isCompact = window.innerWidth < 640;
      s.spriteW = isCompact ? 96 : 120;
      s.spriteH = isCompact ? 124 : 156;
      s.reducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      if (!s.initialized) {
        s.x = Math.round(bounds.minX + prefsRef.current.xRatio * (bounds.maxX - bounds.minX));
        s.y = Math.round(bounds.minY + prefsRef.current.yRatio * (bounds.maxY - bounds.minY));
        s.targetX = s.x;
        s.targetY = s.y;
        s.nextBlinkAt = Date.now() + 2600;
        s.nextIdleVariantAt = Date.now() + 4000;
        s.initialized = true;
      } else if (s.behavior === 'ledgeSit') {
        const geo = getComposerGeometry(true);
        if (geo) {
          s.x = geo.perchX;
          s.y = geo.perchY;
          s.perchX = geo.perchX;
          s.perchY = geo.perchY;
        }
      } else {
        s.x = Math.max(bounds.minX, Math.min(bounds.maxX, s.x));
        s.y = Math.max(bounds.minY, Math.min(bounds.maxY, s.y));
        s.targetX = Math.max(bounds.minX, Math.min(bounds.maxX, s.targetX));
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.targetY));
      }
      if (containerRef.current) {
        containerRef.current.style.transform = `translate3d(${Math.round(s.x)}px, ${Math.round(s.y)}px, 0)`;
      }
    };

    updateMetrics();
    window.addEventListener('resize', updateMetrics, { passive: true });
    window.visualViewport?.addEventListener('resize', updateMetrics, { passive: true });
    window.visualViewport?.addEventListener('scroll', updateMetrics, { passive: true });
    return () => {
      window.removeEventListener('resize', updateMetrics);
      window.visualViewport?.removeEventListener('resize', updateMetrics);
      window.visualViewport?.removeEventListener('scroll', updateMetrics);
    };
  }, [getComposerGeometry]);

  // Initial time-aware warm greeting via Gemini (at most once per session)
  useEffect(() => {
    if (!isMounted) return;
    setBehaviorState('wave', 2300);
    if (greetedOnceRef.current) return;
    greetedOnceRef.current = true;
    const t = window.setTimeout(() => {
      void triggerSmartCompanionReaction('greet');
    }, 800);
    return () => window.clearTimeout(t);
  }, [isMounted, setBehaviorState, triggerSmartCompanionReaction]);

  // Passive mouse/pointer tracking + privacy-safe composer typing observer
  useEffect(() => {
    if (!isMounted) return;

    const onPointerMove = (e: PointerEvent) => {
      const s = simRef.current;
      s.pointerX = e.clientX;
      s.pointerY = e.clientY;
      s.pointerMovedAt = Date.now();
    };

    const handleTypingSignal = (target: HTMLElement | null, isKeyEvent: boolean) => {
      if (!target || target.dataset?.buddyComposer !== 'true') return;
      const geo = getComposerGeometry(true);
      if (!geo) return;

      const s = simRef.current;
      const now = Date.now();
      s.composerFocused = true;
      s.caretApproxX = geo.caretX;
      s.perchX = geo.perchX;
      s.perchY = geo.perchY;

      if (isKeyEvent) {
        s.lastKeyAt = now;
        s.lastInteractionAt = now;
        s.keyTimestamps = [...s.keyTimestamps.filter((t) => now - t < 1400), now];
        const fast = s.keyTimestamps.length >= 5;
        setMood(fast ? 'happy' : 'curious');

        if (
          !dragRef.current.active &&
          !miniGameRef.current.active &&
          !s.reducedMotion &&
          s.behavior !== 'approachComposer' &&
          s.behavior !== 'climb' &&
          s.behavior !== 'ledgeSit'
        ) {
          s.targetX = geo.perchX;
          s.targetY = Math.min(getViewportBounds(s.spriteW, s.spriteH).maxY, geo.perchY + 34);
          setBehaviorState('approachComposer', 6000);
        } else if (s.behavior === 'ledgeSit' && fast) {
          s.excitedFlashUntil = now + 950;
          if (now - s.lastSpeechAt > 12000) {
            spawnParticle('✨');
          }
        }
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      handleTypingSignal(e.target as HTMLElement | null, false);
    };
    const onInput = (e: Event) => {
      handleTypingSignal(e.target as HTMLElement | null, true);
    };
    const onFocusOut = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.dataset?.buddyComposer === 'true') {
        simRef.current.composerFocused = false;
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('focusin', onFocusIn, { passive: true });
    document.addEventListener('input', onInput, { passive: true });
    document.addEventListener('focusout', onFocusOut, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('input', onInput);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, [isMounted, getComposerGeometry, setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);

  // Mini-Game ("Catch Miko") 1s countdown loop
  useEffect(() => {
    if (!isMounted || !miniGame.active) return;
    const timer = window.setInterval(() => {
      setMiniGame((prev) => {
        if (!prev.active) return prev;
        if (prev.secondsLeft <= 1) {
          setBehaviorState('secret', 2600);
          showBubble(`Hehe~ ${prev.score}! You caught me! ♥`, 3000);
          spawnParticle('★');
          playBuddySfx('secret', prefsRef.current.soundEnabled);
          return { active: false, score: prev.score, secondsLeft: 0 };
        }
        return { ...prev, secondsLeft: prev.secondsLeft - 1 };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isMounted, miniGame.active, setBehaviorState, showBubble, spawnParticle]);

  // Optional window event hook so mini-game could still be launched externally if needed
  useEffect(() => {
    if (!isMounted) {
      setMiniGame({ active: false, score: 0, secondsLeft: 0 });
      return;
    }
    const onStartGame = () => {
      setMiniGame({ active: true, score: 0, secondsLeft: 15 });
      setMood('happy');
      setBehaviorState('jump', 1600);
      showBubble('Catch me if you can~!', 2400);
      playBuddySfx('jump', prefsRef.current.soundEnabled);
    };
    window.addEventListener('p2p:buddy-start-minigame', onStartGame);
    return () => window.removeEventListener('p2p:buddy-start-minigame', onStartGame);
  }, [isMounted, setBehaviorState, showBubble]);

  // Main 60fps Animation + Physics + Behavior Engine
  useEffect(() => {
    if (!isMounted) return;

    let rafId = 0;
    let hopTimerId: number | null = null;
    let pauseTimerId: number | null = null;
    let lastTs = performance.now();
    let sleepTick = 0;
    let disposed = false;

    const chooseNextAutonomousAction = (now: number) => {
      const s = simRef.current;
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      const freq = freqFactor(prefsRef.current.animationFrequency);
      const period = getTimePeriod();
      const idleFor = now - s.lastInteractionAt;

      if (s.reducedMotion) {
        setBehaviorState('idle', 5000);
        return;
      }

      if (miniGameRef.current.active) {
        s.targetX = bounds.minX + Math.random() * (bounds.maxX - bounds.minX);
        s.targetY = bounds.minY + Math.random() * (bounds.maxY - bounds.minY);
        setBehaviorState('run', 1800);
        return;
      }

      if (idleFor > 60000 && period === 'night') setMood('sleepy');
      else if (idleFor > 45000) setMood('bored');

      if (
        idleFor > 36000 / freq &&
        now - s.lastAttentionAt > 42000 / freq &&
        s.behavior !== 'sleep' &&
        s.behavior !== 'ledgeSit'
      ) {
        s.lastAttentionAt = now;
        const pick: BehaviorState = Math.random() < 0.45 ? 'wave' : Math.random() < 0.75 ? 'jump' : 'edgePeek';
        if (pick === 'edgePeek') {
          s.peekSide = s.x < (bounds.minX + bounds.maxX) / 2 ? 'left' : 'right';
          s.targetX = s.peekSide === 'left' ? bounds.offsetLeft - 6 : bounds.offsetLeft + bounds.vw - s.spriteW + 6;
          s.targetY = Math.max(bounds.minY + 30, Math.min(bounds.maxY - 60, s.y));
          setBehaviorState('edgePeek', 4200);
          return;
        }
        setBehaviorState(pick, 2200);
        spawnParticle(pick === 'jump' ? '✨' : '♥');
        void triggerSmartCompanionReaction('idle_attention');
        return;
      }

      const roll = Math.random();
      const wanderBias = prefsRef.current.animationFrequency === 'low' ? 0.22 : 0.36;
      if (roll < wanderBias) {
        const maxDx = Math.min(280, (bounds.maxX - bounds.minX) * 0.7);
        const maxDy = Math.min(180, (bounds.maxY - bounds.minY) * 0.55);
        s.targetX = Math.max(bounds.minX, Math.min(bounds.maxX, s.x + (Math.random() * 2 - 1) * maxDx));
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.y + (Math.random() * 2 - 1) * maxDy));
        setBehaviorState('walk', 3000 + Math.random() * 2600);
      } else if (roll < wanderBias + 0.1) {
        s.targetX =
          s.x > (bounds.minX + bounds.maxX) / 2
            ? bounds.minX + Math.random() * 80
            : bounds.maxX - Math.random() * 80;
        s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, bounds.maxY - Math.random() * 140));
        setBehaviorState('run', 2400 + Math.random() * 1200);
      } else if (roll < 0.56) {
        s.peekSide = Math.random() < 0.5 ? 'left' : 'right';
        s.targetX = s.peekSide === 'left' ? bounds.offsetLeft - 6 : bounds.offsetLeft + bounds.vw - s.spriteW + 6;
        s.targetY = Math.max(bounds.minY + 40, Math.min(bounds.maxY - 60, s.y));
        setBehaviorState('edgePeek', 4200);
        if (Math.random() < 0.5 && now - s.lastSpeechAt > 14000) {
          spawnParticle('?');
        }
      } else if (roll < 0.68) {
        setBehaviorState('curious', 2600 + Math.random() * 1600);
      } else if (roll < 0.8) {
        setBehaviorState('sit', 5000 + Math.random() * 4500);
      } else if (roll < 0.9 || (period === 'night' && roll < 0.96)) {
        setMood('sleepy');
        setBehaviorState('yawn', 1900);
      } else {
        const act: BehaviorState = Math.random() < 0.55 ? 'jump' : 'wave';
        setBehaviorState(act, 1900);
        if (act === 'jump') {
          s.squashX = 1.12;
          s.squashY = 0.86;
          spawnParticle('✨');
        }
      }
    };

    const tick = (ts: number) => {
      if (disposed) return;
      if (document.hidden || suspendedRef.current) {
        lastTs = ts;
        pauseTimerId = window.setTimeout(() => {
          pauseTimerId = null;
          if (!disposed) rafId = window.requestAnimationFrame(tick);
        }, 180);
        return;
      }

      const dt = Math.min(0.05, Math.max(0.004, (ts - lastTs) / 1000));
      lastTs = ts;
      const now = Date.now();
      const s = simRef.current;
      const freq = freqFactor(prefsRef.current.animationFrequency);
      const bounds = getViewportBounds(s.spriteW, s.spriteH);

      s.squashX += (1 - s.squashX) * Math.min(1, dt * 11);
      s.squashY += (1 - s.squashY) * Math.min(1, dt * 11);

      const eyeCenterX = s.x + s.spriteW * 0.5;
      const eyeCenterY = s.y + s.spriteH * 0.38;
      let targetLookX = s.pointerX;
      let hasLookTarget = now - s.pointerMovedAt < 3500 && s.pointerX > -500;
      if (s.behavior === 'ledgeSit' && s.composerFocused) {
        targetLookX = s.caretApproxX;
        hasLookTarget = true;
      }
      if (hasLookTarget && s.behavior !== 'drag' && s.behavior !== 'sleep') {
        const ldx = targetLookX - eyeCenterX;
        const desiredTilt =
          s.behavior === 'curious' || s.behavior === 'ledgeSit'
            ? Math.max(-5, Math.min(5, (ldx / 200) * 5))
            : Math.max(-2.5, Math.min(2.5, (ldx / 240) * 2.5));
        s.headTiltDeg += (desiredTilt - s.headTiltDeg) * Math.min(1, dt * 7);
      } else {
        s.headTiltDeg += (0 - s.headTiltDeg) * Math.min(1, dt * 6);
      }

      if (now >= s.nextBlinkAt) {
        s.blinkUntil = now + (Math.random() < 0.16 ? 200 : 135);
        s.nextBlinkAt = now + (2400 + Math.random() * 2900) / Math.max(0.7, freq);
      }
      if (now >= s.nextIdleVariantAt) {
        s.idlePoseIndex = (s.idlePoseIndex + 1) % 4;
        s.nextIdleVariantAt = now + 3200 + Math.random() * 2400;
      }
      const isBlinking = now < s.blinkUntil;

      if (!dragRef.current.active) {
        if (s.falling) {
          s.vy += 1250 * dt;
          s.y += s.vy * dt;
          if (s.y >= s.fallTargetY) {
            s.y = s.fallTargetY;
            s.vy = 0;
            s.falling = false;
            s.squashX = 1.16;
            s.squashY = 0.84;
            const xRatio = (s.x - bounds.minX) / Math.max(1, bounds.maxX - bounds.minX);
            const yRatio = (s.y - bounds.minY) / Math.max(1, bounds.maxY - bounds.minY);
            saveBuddyPositionRatio(xRatio, yRatio);
            if (s.behavior === 'hopDown') {
              setBehaviorState('idle', 1800);
            }
          }
        }

        if (s.behavior === 'ledgeSit') {
          const geo = getComposerGeometry();
          if (!geo) {
            setBehaviorState('hopDown', 900);
            s.falling = true;
            s.fallTargetY = bounds.maxY - 6;
            s.vy = -120;
          } else {
            s.x += (geo.perchX - s.x) * Math.min(1, dt * 10);
            s.y += (geo.perchY - s.y) * Math.min(1, dt * 10);
            s.facing = geo.caretX < s.x + s.spriteW * 0.5 ? -1 : 1;

            const silenceMs = now - Math.max(s.lastKeyAt, s.ledgeSatAt);
            if ((!s.composerFocused && silenceMs > 2600) || silenceMs > 5600) {
              setBehaviorState('wave', 1100);
              if (hopTimerId !== null) window.clearTimeout(hopTimerId);
              hopTimerId = window.setTimeout(() => {
                hopTimerId = null;
                if (disposed) return;
                if (simRef.current.behavior === 'wave' || simRef.current.behavior === 'ledgeSit') {
                  simRef.current.falling = true;
                  simRef.current.vy = -180;
                  simRef.current.fallTargetY = Math.min(
                    getViewportBounds(simRef.current.spriteW, simRef.current.spriteH).maxY,
                    simRef.current.y + 52
                  );
                  setBehaviorState('hopDown', 1100);
                }
              }, 950);
            }
          }
        } else if (s.behavior === 'climb') {
          const tClimb = Math.min(1, (now - s.climbStartedAt) / 620);
          const ease = 1 - Math.pow(1 - tClimb, 3);
          s.x = s.climbStartX + (s.perchX - s.climbStartX) * ease;
          s.y = s.climbStartY + (s.perchY - s.climbStartY) * ease - Math.sin(tClimb * Math.PI) * 14;
          if (tClimb >= 1) {
            s.x = s.perchX;
            s.y = s.perchY;
            s.squashX = 1.1;
            s.squashY = 0.9;
            s.ledgeSatAt = now;
            setBehaviorState('ledgeSit', 60000);
          }
        } else if (s.behavior === 'approachComposer') {
          const geo = getComposerGeometry();
          if (!geo) {
            setBehaviorState('idle', 1600);
          } else {
            s.perchX = geo.perchX;
            s.perchY = geo.perchY;
            s.targetX = geo.perchX;
            s.targetY = Math.min(bounds.maxY, geo.perchY + 34);
          }
        } else if (
          !s.reducedMotion &&
          now - s.pointerMovedAt < 2500 &&
          (s.behavior === 'idle' || s.behavior === 'sit' || s.behavior === 'curious')
        ) {
          const dist = Math.hypot(s.pointerX - eyeCenterX, s.pointerY - eyeCenterY);
          if (dist < 220 && dist > 38) {
            s.facing = s.pointerX >= eyeCenterX ? 1 : -1;
            if (
              now - s.lastCursorApproachAt > 17000 / freq &&
              dist > 88 &&
              Math.random() < 0.016 * freq
            ) {
              s.lastCursorApproachAt = now;
              s.targetX = Math.max(
                bounds.minX,
                Math.min(bounds.maxX, s.pointerX - s.spriteW * 0.5 + (s.pointerX > eyeCenterX ? -54 : 54))
              );
              s.targetY = Math.max(bounds.minY, Math.min(bounds.maxY, s.pointerY - s.spriteH * 0.5));
              setBehaviorState('walk', 2400);
            }
          }
        }

        if (!s.falling && s.behavior !== 'ledgeSit' && s.behavior !== 'climb' && now >= s.stateUntil) {
          if (s.behavior === 'yawn') {
            setBehaviorState('sleep', 7500 + Math.random() * 5500);
          } else if (s.behavior === 'approachComposer') {
            s.climbStartX = s.x;
            s.climbStartY = s.y;
            s.climbStartedAt = now;
            setBehaviorState('climb', 900);
          } else {
            chooseNextAutonomousAction(now);
          }
        }

        if (
          s.behavior === 'walk' ||
          s.behavior === 'run' ||
          s.behavior === 'approachComposer' ||
          s.behavior === 'edgePeek'
        ) {
          const dx = s.targetX - s.x;
          const dy = s.targetY - s.y;
          const dist = Math.hypot(dx, dy);

          if (dist < 6) {
            s.vx *= Math.max(0, 1 - dt * 12);
            s.vy *= Math.max(0, 1 - dt * 12);
            if (s.behavior === 'approachComposer') {
              s.climbStartX = s.x;
              s.climbStartY = s.y;
              s.climbStartedAt = now;
              setBehaviorState('climb', 900);
            } else if (s.behavior === 'edgePeek') {
              s.facing = s.peekSide === 'left' ? 1 : -1;
            } else if (now < s.stateUntil - 600) {
              setBehaviorState(Math.random() < 0.45 ? 'sit' : 'idle', 2400);
            }
          } else {
            const desiredDir: 1 | -1 = dx >= 0 ? 1 : -1;
            if (desiredDir !== s.facing && Math.abs(dx) > 12) {
              s.facing = desiredDir;
              s.turnPauseUntil = now + 85;
            }
            const speedCap =
              s.behavior === 'run' ? 185 : s.behavior === 'approachComposer' ? 128 : 74;
            const slowFactor = Math.min(1, dist / 28);
            const targetVx = now < s.turnPauseUntil ? 0 : (dx / dist) * speedCap * slowFactor;
            const targetVy = now < s.turnPauseUntil ? 0 : (dy / dist) * speedCap * slowFactor;
            const accel = Math.min(1, dt * 8);
            s.vx += (targetVx - s.vx) * accel;
            s.vy += (targetVy - s.vy) * accel;

            s.x += s.vx * dt;
            s.y += s.vy * dt;

            const actualSpeed = Math.hypot(s.vx, s.vy);
            s.gaitPhase += dt * (3.6 + actualSpeed * 0.088);
          }
        } else {
          s.vx *= Math.max(0, 1 - dt * 10);
          s.vy *= Math.max(0, 1 - dt * 10);
        }

        if (s.behavior === 'sleep') {
          sleepTick += dt;
          if (sleepTick > 2.4) {
            sleepTick = 0;
            spawnParticle('Zzz');
          }
        } else {
          sleepTick = 0;
        }
      }

      const speed = Math.hypot(s.vx, s.vy);
      const isMoving =
        (s.behavior === 'walk' ||
          s.behavior === 'run' ||
          s.behavior === 'approachComposer' ||
          s.behavior === 'edgePeek') &&
        speed > 8;

      const blinkAmt = isBlinking
        ? Math.sin(Math.min(1, Math.max(0, (s.blinkUntil - now) / 140)) * Math.PI)
        : 0;
      const isWinking = now < s.winkUntil;

      let desiredPupilX = 0;
      let desiredPupilY = 0;
      if (s.behavior === 'ledgeSit' && s.composerFocused) {
        const dxCare = s.caretApproxX - eyeCenterX;
        desiredPupilX = Math.max(-1, Math.min(1, dxCare / 120));
        desiredPupilY = 0.65;
      } else if (hasLookTarget && s.behavior !== 'sleep' && s.behavior !== 'drag') {
        const dxPtr = s.pointerX - eyeCenterX;
        const dyPtr = s.pointerY - eyeCenterY;
        desiredPupilX = Math.max(-1, Math.min(1, dxPtr / 180));
        desiredPupilY = Math.max(-1, Math.min(1, dyPtr / 160));
      } else if (s.behavior === 'idle' && s.idlePoseIndex === 1) {
        desiredPupilX = 0.55 * s.facing;
        desiredPupilY = -0.2;
      } else if (s.behavior === 'curious') {
        desiredPupilX = 0.35 * s.facing;
        desiredPupilY = -0.15;
      }
      s.smoothPupilX += (desiredPupilX - s.smoothPupilX) * Math.min(1, dt * 14);
      s.smoothPupilY += (desiredPupilY - s.smoothPupilY) * Math.min(1, dt * 14);

      const breathe = Math.sin(ts * 0.0038);
      const degToRad = Math.PI / 180;
      let targetTurn = 0;
      let badgeMode: BadgeMode = 'none';

      const pose: BuddyPose = {
        ...DEFAULT_BUDDY_POSE,
        squashX: s.squashX,
        squashY: s.squashY * (1 + breathe * 0.012),
        headTilt: s.headTiltDeg * degToRad,
        headNod: s.smoothPupilY * 2.2 + breathe * 0.9,
        pupilX: s.smoothPupilX,
        pupilY: s.smoothPupilY,
        blinkL: blinkAmt,
        blinkR: isWinking ? 1 : blinkAmt,
        velX: s.vx,
        velY: s.vy,
        windTime: ts * 0.001,
      };

      if (s.behavior === 'drag') {
        const heldMs = now - s.dragStartedAt;
        const w = Math.sin(ts * 0.018);
        const comfy = heldMs > 1550;
        pose.expression = comfy ? 'pet' : 'flustered';
        badgeMode = comfy ? 'heart' : 'alert';
        pose.blushIntensity = comfy ? 0.95 : 0.85;
        pose.dragTilt = (s.dragTiltDeg * degToRad) * 0.85;
        pose.offsetY = w * 3;
        pose.legL = 0.22 + w * 0.24;
        pose.kneeL = 0.18;
        pose.legR = -0.22 - w * 0.24;
        pose.kneeR = 0.18;
        if (comfy) {
          pose.claspedHands = true;
        } else {
          pose.armL = -0.35 + w * 0.22;
          pose.armFlareL = 0.44;
          pose.elbowL = -0.35;
          pose.armR = -0.35 - w * 0.22;
          pose.armFlareR = 0.44;
          pose.elbowR = -0.35;
        }
        pose.velX = s.dragVx;
        pose.velY = s.dragVy;
        s.dragVx *= Math.max(0, 1 - dt * 10);
        s.dragVy *= Math.max(0, 1 - dt * 10);
        s.dragTiltDeg *= Math.max(0, 1 - dt * 7);
        pose.shadowOpacity = 0.08;
        pose.shadowScale = 0.55;
        targetTurn = Math.max(-0.32, Math.min(0.32, s.dragVx * 0.0005));
      } else if (isMoving) {
        const phase = ((s.gaitPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const isFast = s.behavior === 'run' || s.behavior === 'approachComposer';
        const sinP = Math.sin(phase);
        const stepArc = Math.abs(sinP);

        targetTurn = s.facing * (isFast ? 0.62 : 0.48);

        const maxHip = isFast ? 0.66 : 0.44;
        const maxKnee = isFast ? 0.72 : 0.42;
        const armSwing = isFast ? 0.62 : 0.42;

        pose.legL = -sinP * maxHip;
        pose.legR = sinP * maxHip;
        pose.kneeL = Math.max(0.05, -Math.cos(phase - 0.22) * maxKnee);
        pose.kneeR = Math.max(0.05, Math.cos(phase - 0.22) * maxKnee);
        pose.footL = Math.sin(phase + 0.4) * (isFast ? 0.22 : 0.14);
        pose.footR = -Math.sin(phase + 0.4) * (isFast ? 0.22 : 0.14);

        pose.armL = sinP * armSwing;
        pose.elbowL = -0.22 - Math.max(0, sinP) * (isFast ? 0.48 : 0.22);
        pose.armR = -sinP * armSwing;
        pose.elbowR = -0.22 - Math.max(0, -sinP) * (isFast ? 0.48 : 0.22);

        pose.offsetY = -stepArc * (isFast ? 7.5 : 4.2);
        pose.bodyLean = s.facing * (isFast ? 0.14 : 0.06);
        pose.shadowScale = 1 - stepArc * 0.15;
        pose.expression = isFast ? 'happy' : 'neutral';
        if (isFast) badgeMode = 'sparks';
      } else if (s.behavior === 'climb') {
        const cPhase = ts * 0.016;
        const alt = Math.sin(cPhase);
        targetTurn = s.facing * 0.42;
        pose.expression = 'curious';
        pose.offsetY = Math.sin(ts * 0.022) * 3;
        pose.legL = -0.35 + alt * 0.35;
        pose.kneeL = 0.55 - alt * 0.25;
        pose.legR = -0.35 - alt * 0.35;
        pose.kneeR = 0.55 + alt * 0.25;
        pose.armFlareL = 1.6 + alt * 0.35;
        pose.armFlareR = 1.6 - alt * 0.35;
        pose.shadowOpacity = 0.1;
        pose.shadowScale = 0.65;
      } else if (s.behavior === 'ledgeSit') {
        const silenceMs = now - Math.max(s.lastKeyAt, s.ledgeSatAt);
        const fastTyping = now < s.excitedFlashUntil;
        targetTurn = s.smoothPupilX * 0.24;
        pose.sittingPose = true;
        pose.armFlareL = 0.14;
        pose.armFlareR = 0.14;
        pose.kneeL = fastTyping ? 0.35 : 0.15;
        pose.kneeR = fastTyping ? -0.35 : -0.15;
        pose.shadowOpacity = 0.12;
        pose.shadowScale = 0.85;

        if (fastTyping) {
          pose.expression = 'excited';
          badgeMode = 'music';
          pose.offsetY = -Math.abs(Math.sin(ts * 0.014)) * 4.5;
        } else if (s.composerFocused && silenceMs > 1800) {
          pose.expression = 'curious';
          badgeMode = 'question';
          pose.headTilt += 0.12;
        } else if (s.composerFocused && silenceMs < 700) {
          pose.expression = 'curious';
          pose.headNod += 2;
          pose.headTilt += 0.06;
        } else {
          pose.expression = 'happy';
        }
      } else if (s.behavior === 'jump' || s.behavior === 'hopDown') {
        const phase =
          s.behavior === 'hopDown' ? 0.5 : Math.max(0, Math.min(1, ((s.stateUntil - now) % 640) / 640));
        const isCrouch = s.behavior === 'jump' && phase < 0.16;
        if (isCrouch) {
          pose.offsetY = 7;
          pose.squashX *= 1.1;
          pose.squashY *= 0.88;
        } else {
          pose.expression = s.falling && s.vy > 180 ? 'flustered' : 'happy';
          badgeMode = s.behavior === 'jump' ? 'sparks' : 'none';
          pose.offsetY = s.behavior === 'hopDown' ? 0 : -Math.sin(phase * Math.PI) * 26;
          pose.legL = -0.32;
          pose.kneeL = 0.42;
          pose.legR = 0.28;
          pose.kneeR = 0.36;
          pose.armFlareL = 1.25;
          pose.armFlareR = 1.25;
          pose.shadowOpacity = 0.14;
          pose.shadowScale = 0.65;
        }
      } else if (s.behavior === 'sit') {
        pose.sittingPose = true;
        pose.offsetY = 18;
        pose.claspedHands = true;
        pose.expression = mood === 'happy' || mood === 'affectionate' ? 'happy' : 'neutral';
        pose.shadowScale = 1.08;
      } else if (s.behavior === 'sleep') {
        pose.sleepingPose = true;
        pose.expression = 'sleeping';
        badgeMode = 'zzz';
        pose.shadowScale = 1.16;
      } else if (s.behavior === 'yawn') {
        pose.expression = 'yawn';
        pose.halfLid = 0.48;
        pose.armFlareR = 2.15;
        pose.armR = -0.2;
        pose.elbowR = -1.6;
        pose.squashY *= 1.03;
      } else if (s.behavior === 'wave') {
        const useClasped = Math.floor(ts / 1150) % 2 === 0;
        pose.expression = 'happy';
        pose.claspedHands = useClasped;
        badgeMode = useClasped ? 'sparks' : 'heart';
        if (!useClasped) {
          pose.armFlareR = 2.08 + Math.sin(ts * 0.014) * 0.26;
          pose.armR = 0;
          pose.elbowR = -0.35;
        }
        pose.headTilt = 0.04 + Math.sin(ts * 0.009) * 0.05;
      } else if (s.behavior === 'pet') {
        pose.expression = 'pet';
        badgeMode = 'heart';
        pose.blushIntensity = 0.96;
        pose.claspedHands = true;
        pose.headTilt = Math.sin(ts * 0.008) * 0.11;
      } else if (s.behavior === 'excited') {
        pose.expression = 'excited';
        badgeMode = 'music';
        pose.blushIntensity = 0.85;
        pose.offsetY = -Math.abs(Math.sin(ts * 0.012)) * 8;
        pose.armFlareL = 2.05;
        pose.armFlareR = 2.05;
        pose.elbowL = -0.25;
        pose.elbowR = -0.25;
      } else if (s.behavior === 'secret') {
        pose.expression = 'secret';
        badgeMode = 'star';
        pose.blushIntensity = 0.92;
        pose.claspedHands = true;
        pose.offsetY = -Math.abs(Math.sin(ts * 0.01)) * 6;
      } else if (s.behavior === 'emotion') {
        const vis = mapEmotionToVisual(s.activeEmotion);
        pose.expression = vis.expression;
        badgeMode = vis.badge;
        pose.blushIntensity =
          s.activeEmotion === 'love' || s.activeEmotion === 'flirt' || s.activeEmotion === 'blush'
            ? 0.98
            : 0.55;
        if (s.activeEmotion === 'excited' || s.activeEmotion === 'happy') {
          pose.offsetY = -Math.abs(Math.sin(ts * 0.01)) * 5;
        }
      } else if (s.behavior === 'edgePeek') {
        targetTurn = s.peekSide === 'left' ? 0.35 : -0.35;
        pose.expression = 'curious';
        badgeMode = 'sparks';
        pose.headTilt = s.peekSide === 'left' ? -0.14 : 0.14;
        pose.shadowOpacity = 0.06;
      } else if (s.behavior === 'curious') {
        pose.expression = 'curious';
        badgeMode = 'question';
        pose.claspedHands = true;
        pose.headTilt += 0.11;
      } else {
        targetTurn = s.smoothPupilX * 0.18;
        const mode = s.idlePoseIndex % 4;
        if (mode === 2) {
          pose.expression = 'happy';
          pose.claspedHands = true;
        } else if (mode === 3) {
          pose.headTilt += 0.08;
        }
      }

      if (now < s.emotionUntil && s.behavior !== 'drag' && s.behavior !== 'sleep' && !isMoving) {
        const vis = mapEmotionToVisual(s.activeEmotion);
        pose.expression = vis.expression;
        badgeMode = vis.badge;
      }

      const prevTurn = s.smoothYaw;
      s.smoothYaw += (targetTurn - s.smoothYaw) * Math.min(1, dt * 9);
      s.yawVel = (s.smoothYaw - prevTurn) / Math.max(0.004, dt);
      pose.turnRatio = s.smoothYaw;

      if (containerRef.current) {
        containerRef.current.style.transform = `translate3d(${Math.round(s.x)}px, ${Math.round(s.y)}px, 0)`;
      }
      if (glb3DRef.current) {
        glb3DRef.current.applyPose(pose, badgeMode, s.behavior);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      if (!document.hidden) lastTs = performance.now();
    };
    document.addEventListener('visibilitychange', onVisibility);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      if (hopTimerId !== null) window.clearTimeout(hopTimerId);
      if (pauseTimerId !== null) window.clearTimeout(pauseTimerId);
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isMounted, mood, getComposerGeometry, setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);

  const triggerPetReaction = useCallback(() => {
    const newCount = incrementBuddyPetCount();
    setMood('affectionate');
    if (newCount > 0 && newCount % 10 === 0) {
      setBehaviorState('secret', 2800);
      spawnParticle('★');
      playBuddySfx('secret', prefsRef.current.soundEnabled);
    } else {
      setBehaviorState('pet', 2400);
      spawnParticle('♥');
      playBuddySfx('pet', prefsRef.current.soundEnabled);
    }
    void triggerSmartCompanionReaction('pet', newCount);
  }, [setBehaviorState, spawnParticle, triggerSmartCompanionReaction]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();

    const s = simRef.current;
    s.lastInteractionAt = Date.now();
    s.falling = false;

    const rect = e.currentTarget.getBoundingClientRect();
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    const inHeadZone = relY <= 0.5;

    const d = dragRef.current;
    d.active = true;
    d.pointerId = e.pointerId;
    d.startX = e.clientX;
    d.startY = e.clientY;
    d.startSpriteX = s.x;
    d.startSpriteY = s.y;
    d.lastClientX = e.clientX;
    d.movedDistance = 0;
    d.headZone = inHeadZone;
    d.headRubDistance = 0;
    d.headLastDx = 0;
    d.headDirChanges = 0;
    d.petTriggered = false;

    // Long press on head or body only triggers affectionate pet reaction (NEVER any menu)
    if (d.longPressTimer !== null) window.clearTimeout(d.longPressTimer);
    d.longPressTimer = window.setTimeout(() => {
      if (dragRef.current.active && dragRef.current.movedDistance < 10) {
        dragRef.current.petTriggered = true;
        triggerPetReaction();
      }
    }, 440);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handlePointerMoveOnBuddy = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;

    const s = simRef.current;
    const dxTotal = e.clientX - d.startX;
    const dyTotal = e.clientY - d.startY;
    const dist = Math.hypot(dxTotal, dyTotal);
    const stepDx = e.clientX - d.lastClientX;
    d.lastClientX = e.clientX;
    d.movedDistance = Math.max(d.movedDistance, dist);

    if (d.movedDistance > 10 && d.longPressTimer !== null) {
      window.clearTimeout(d.longPressTimer);
      d.longPressTimer = null;
    }

    if (d.headZone && !d.petTriggered && Math.abs(dyTotal) < 22 && dist < 34) {
      d.headRubDistance += Math.abs(stepDx);
      if (Math.abs(stepDx) > 1.5) {
        const sign = stepDx > 0 ? 1 : -1;
        if (d.headLastDx !== 0 && sign !== d.headLastDx) d.headDirChanges += 1;
        d.headLastDx = sign;
      }
      if (d.headRubDistance >= 26 && (d.headDirChanges >= 1 || d.headRubDistance >= 42)) {
        d.petTriggered = true;
        triggerPetReaction();
      }
      return;
    }

    if (d.petTriggered && Math.abs(dyTotal) < 28 && dist < 42) {
      if (Math.random() < 0.08) spawnParticle('♥');
      return;
    }

    if (d.movedDistance > 10) {
      if (s.behavior !== 'drag') {
        s.dragStartedAt = Date.now();
        setBehaviorState('drag', 60000);
        playBuddySfx('drag', prefsRef.current.soundEnabled);
      }
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      const nextX = Math.max(bounds.minX, Math.min(bounds.maxX, d.startSpriteX + dxTotal));
      const nextY = Math.max(bounds.minY, Math.min(bounds.maxY, d.startSpriteY + dyTotal));
      s.dragVx = (nextX - s.x) * 45;
      s.dragVy = (nextY - s.y) * 45;
      s.x = nextX;
      s.y = nextY;
      s.targetX = s.x;
      s.targetY = s.y;
      s.dragTiltDeg = Math.max(-20, Math.min(20, -stepDx * 1.6));
      if (Math.abs(stepDx) > 2) s.facing = stepDx >= 0 ? 1 : -1;
    }
  };

  const finishPointerInteraction = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;

    d.active = false;
    d.pointerId = null;
    if (d.longPressTimer !== null) {
      window.clearTimeout(d.longPressTimer);
      d.longPressTimer = null;
    }
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    const s = simRef.current;
    s.dragTiltDeg = 0;

    if (d.petTriggered) return;

    if (d.movedDistance > 10) {
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      const geo = getComposerGeometry();
      if (geo && Math.abs(s.y - geo.perchY) < 42 && s.x >= geo.barRect.left && s.x <= geo.barRect.right - 40) {
        s.x = Math.max(geo.barRect.left + 12, Math.min(geo.barRect.right - s.spriteW - 60, s.x));
        s.y = geo.perchY;
        s.ledgeSatAt = Date.now();
        setBehaviorState('ledgeSit', 9000);
        spawnParticle('✨');
        return;
      }
      s.falling = true;
      s.vy = 40;
      s.fallTargetY = Math.min(bounds.maxY, Math.max(s.y, bounds.maxY - Math.random() * 48));
      setBehaviorState('hopDown', 1200);
      return;
    }

    if (miniGameRef.current.active) {
      setMiniGame((prev) => (prev.active ? { ...prev, score: prev.score + 1 } : prev));
      setBehaviorState('jump', 1200);
      spawnParticle('★');
      playBuddySfx('score', prefsRef.current.soundEnabled);
      const bounds = getViewportBounds(s.spriteW, s.spriteH);
      s.targetX = bounds.minX + Math.random() * (bounds.maxX - bounds.minX);
      s.targetY = bounds.minY + Math.random() * (bounds.maxY - bounds.minY);
      window.setTimeout(() => {
        if (miniGameRef.current.active) setBehaviorState('run', 1800);
      }, 280);
      return;
    }

    const now = Date.now();
    const gap = now - s.lastTapAt;
    s.lastTapAt = now;
    s.rapidTapCount = gap < 1800 ? s.rapidTapCount + 1 : 1;

    if (s.rapidTapCount >= 5) {
      const cycle: BehaviorState[] = ['curious', 'jump', 'excited', 'secret'];
      const chosen = cycle[s.rapidTapCount % cycle.length];
      setMood(chosen === 'secret' ? 'affectionate' : 'curious');
      setBehaviorState(chosen, 2200);
      spawnParticle(chosen === 'secret' ? '★' : '💕');
      playBuddySfx(chosen === 'secret' ? 'secret' : 'tap', prefsRef.current.soundEnabled);
      void triggerSmartCompanionReaction('rapidTap');
    } else if (gap < 340 && s.rapidTapCount >= 2) {
      s.squashX = 1.14;
      s.squashY = 0.86;
      s.winkUntil = now + 420;
      setMood('happy');
      setBehaviorState('jump', 1900);
      spawnParticle('✨');
      playBuddySfx('jump', prefsRef.current.soundEnabled);
      void triggerSmartCompanionReaction('doubleTap');
    } else if (d.headZone) {
      triggerPetReaction();
    } else {
      const pick: BehaviorState =
        Math.random() < 0.4 ? 'wave' : Math.random() < 0.72 ? 'curious' : 'excited';
      if (pick === 'wave') s.winkUntil = now + 380;
      setMood('affectionate');
      setBehaviorState(pick, 2200);
      spawnParticle(pick === 'curious' ? '?' : '♥');
      playBuddySfx('tap', prefsRef.current.soundEnabled);
      void triggerSmartCompanionReaction('tap');
    }
  };

  if (!isMounted) return null;

  const s = simRef.current;

  return (
    <div
      className={`fixed inset-0 pointer-events-none z-[42] overflow-hidden select-none ${
        suspended ? 'invisible' : ''
      }`}
      aria-hidden={suspended}
      aria-live="off"
    >
      {miniGame.active && (
        <div className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#202C33]/95 border border-slate-200 dark:border-slate-700 shadow-lg text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-3 tabular-nums">
          <span>Catch Miko</span>
          <span className="text-[#00A884]">Score: {miniGame.score}</span>
          <span className="text-slate-500 dark:text-slate-400">{miniGame.secondsLeft}s</span>
        </div>
      )}

      <div
        ref={containerRef}
        style={{
          width: `${s.spriteW}px`,
          height: `${s.spriteH}px`,
          transform: `translate3d(${Math.round(s.x)}px, ${Math.round(s.y)}px, 0)`,
          willChange: 'transform',
        }}
        className="fixed left-0 top-0 pointer-events-none"
      >
        {speech && (
          <div className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-10 w-max max-w-[196px] px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#202C33]/95 text-slate-800 dark:text-slate-100 border border-slate-200/90 dark:border-slate-700/90 shadow-md text-[11px] font-medium leading-tight text-center whitespace-normal break-words">
            {speech}
          </div>
        )}

        {particles.map((pt) => (
          <span
            key={pt.id}
            style={{ transform: `translate3d(${pt.offsetX}px, 0, 0)` }}
            className="pointer-events-none absolute -top-3 left-1/2 text-xs font-bold text-[#00A884] dark:text-emerald-300 animate-bounce drop-shadow-sm"
          >
            {pt.text}
          </span>
        ))}

        {glbStatus !== 'error' && (
          <GlbErrorBoundary onError={() => setGlbStatus('error')}>
            <Suspense fallback={null}>
              <div
                className={
                  glbStatus === 'ready'
                    ? 'w-full h-full pointer-events-none'
                    : 'w-full h-full opacity-0 pointer-events-none'
                }
              >
                <LazyChitandaGlbMate
                  ref={glb3DRef}
                  modelUrl="/buddy/Chibi_catgirl.glb"
                  paused={!isVisible}
                  onReady={() => setGlbStatus('ready')}
                  onFallbackRequired={() => setGlbStatus('error')}
                />
              </div>
            </Suspense>
          </GlbErrorBoundary>
        )}

        {/* Direct interaction hitbox — triggers natural affectionate reactions & dragging only (zero popup menu) */}
        <div
          role="button"
          data-no-tab-swipe="true"
          tabIndex={0}
          aria-label="Miko — tap, pet her head, or drag her around"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMoveOnBuddy}
          onPointerUp={finishPointerInteraction}
          onPointerCancel={finishPointerInteraction}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              simRef.current.winkUntil = Date.now() + 450;
              setBehaviorState('wave', 2000);
              playBuddySfx('tap', prefs.soundEnabled);
              void triggerSmartCompanionReaction('tap');
            }
          }}
          style={{ touchAction: 'none' }}
          className={`pointer-events-auto absolute top-0 left-0 right-0 ${
            isLedgeSitting ? 'h-[68%]' : 'h-full'
          } cursor-grab active:cursor-grabbing focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00A884] rounded-2xl`}
        />
      </div>
    </div>
  );
}
