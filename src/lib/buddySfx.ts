// Lightweight zero-asset Web Audio cute micro-sounds for P2P Buddy – Chitanda

let sharedAudioCtx: AudioContext | null = null;
let buddyBlockedForCall = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined' || buddyBlockedForCall) return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function suspendBuddyAudio(): void {
  if (!sharedAudioCtx) return;
  try {
    if (sharedAudioCtx.state === 'running') {
      void sharedAudioCtx.suspend().catch(() => {});
    }
  } catch {
    // Ignore
  }
}

export function closeBuddyAudio(): void {
  const ctx = sharedAudioCtx;
  sharedAudioCtx = null;
  if (!ctx) return;
  try {
    if (ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
  } catch {
    // Ignore
  }
}

export function setBuddyAudioBlockedForCall(blocked: boolean): void {
  buddyBlockedForCall = blocked;
  if (blocked) {
    closeBuddyAudio();
  }
}

export type BuddySfxKind = 'tap' | 'pet' | 'jump' | 'drag' | 'secret' | 'score';

export function playBuddySfx(kind: BuddySfxKind, enabled: boolean): void {
  if (!enabled || buddyBlockedForCall) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const playTone = (freqStart: number, freqEnd: number, offset: number, dur: number, vol = 0.045) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqStart, now + offset);
      osc.frequency.exponentialRampToValueAtTime(Math.max(80, freqEnd), now + offset + dur);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.linearRampToValueAtTime(vol, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.01);
    };

    switch (kind) {
      case 'tap':
        playTone(620, 860, 0, 0.09, 0.035);
        break;
      case 'pet':
        playTone(540, 680, 0, 0.09, 0.03);
        playTone(680, 840, 0.07, 0.11, 0.03);
        break;
      case 'jump':
        playTone(480, 960, 0, 0.14, 0.04);
        break;
      case 'drag':
        playTone(720, 520, 0, 0.10, 0.03);
        break;
      case 'secret':
        playTone(660, 880, 0, 0.09, 0.04);
        playTone(880, 1175, 0.08, 0.11, 0.04);
        playTone(1175, 1320, 0.17, 0.14, 0.04);
        break;
      case 'score':
        playTone(784, 1046, 0, 0.11, 0.045);
        break;
    }
  } catch {
    // Ignore audio context blocks in restricted environments
  }
}
