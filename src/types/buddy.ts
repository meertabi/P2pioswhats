export type FaceExpression =
  | 'neutral'
  | 'happy'
  | 'curious'
  | 'flustered'
  | 'excited'
  | 'yawn'
  | 'sleeping'
  | 'pet'
  | 'secret'
  | 'love'
  | 'flirt'
  | 'blush'
  | 'sad'
  | 'cry'
  | 'angry'
  | 'pout';

export type BadgeMode =
  | 'none'
  | 'sparks'
  | 'question'
  | 'music'
  | 'star'
  | 'alert'
  | 'heart'
  | 'zzz'
  | 'angry'
  | 'tear'
  | 'blush';

export type BuddyEmotion =
  | 'love'
  | 'happy'
  | 'flirt'
  | 'blush'
  | 'sad'
  | 'cry'
  | 'angry'
  | 'pout'
  | 'curious'
  | 'excited'
  | 'sleepy';

export interface BuddyPose {
  expression: FaceExpression;
  offsetX: number;
  offsetY: number;
  headTilt: number;
  headNod: number;
  pupilX: number;
  pupilY: number;
  blinkL: number;
  blinkR: number;
  halfLid: number;
  blushIntensity: number;
  squashX: number;
  squashY: number;
  turnRatio: number;
  dragTilt: number;
  bodyLean: number;
  legL: number;
  kneeL: number;
  footL: number;
  legR: number;
  kneeR: number;
  footR: number;
  armL: number;
  armFlareL: number;
  elbowL: number;
  armR: number;
  armFlareR: number;
  elbowR: number;
  claspedHands: boolean;
  sittingPose: boolean;
  sleepingPose: boolean;
  velX: number;
  velY: number;
  windTime: number;
  shadowOpacity: number;
  shadowScale: number;
}

export const DEFAULT_BUDDY_POSE: BuddyPose = {
  expression: 'neutral',
  offsetX: 0,
  offsetY: 0,
  headTilt: 0,
  headNod: 0,
  pupilX: 0,
  pupilY: 0,
  blinkL: 0,
  blinkR: 0,
  halfLid: 0,
  blushIntensity: 0.42,
  squashX: 1,
  squashY: 1,
  turnRatio: 0,
  dragTilt: 0,
  bodyLean: 0,
  legL: 0,
  kneeL: 0,
  footL: 0,
  legR: 0,
  kneeR: 0,
  footR: 0,
  armL: 0,
  armFlareL: 0,
  elbowL: 0,
  armR: 0,
  armFlareR: 0,
  elbowR: 0,
  claspedHands: false,
  sittingPose: false,
  sleepingPose: false,
  velX: 0,
  velY: 0,
  windTime: 0,
  shadowOpacity: 0.35,
  shadowScale: 1,
};

export interface BuddyMateHandle {
  applyPose: (pose: BuddyPose, badgeMode?: BadgeMode, behavior?: string) => void;
}

export interface BuddyEmotionEventDetail {
  emotion: BuddyEmotion;
  bubble?: string;
  conversationId?: string;
  durationMs?: number;
}

const BUDDY_EMOTION_EVENT = 'p2p:buddy-emotion';

export function dispatchBuddyEmotion(detail: BuddyEmotionEventDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<BuddyEmotionEventDetail>(BUDDY_EMOTION_EVENT, { detail }));
}

export function subscribeBuddyEmotion(
  handler: (detail: BuddyEmotionEventDetail) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<BuddyEmotionEventDetail>;
    if (custom.detail?.emotion) {
      handler(custom.detail);
    }
  };
  window.addEventListener(BUDDY_EMOTION_EVENT, listener);
  return () => window.removeEventListener(BUDDY_EMOTION_EVENT, listener);
}
