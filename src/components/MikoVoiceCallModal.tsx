import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Phone, PhoneOff, X } from 'lucide-react';
import type { MikoCallStatus } from '../types/index.ts';
import { getAuthToken } from '../lib/api.ts';
import {
  startMikoVoiceCallSession,
  type MikoCallAgentState,
  type MikoCallCaption,
  type MikoCallEndReason,
  type MikoVoiceCallController,
} from '../lib/mikoCallAudio.ts';

interface MikoVoiceCallModalProps {
  confirmOpen: boolean;
  callStatus: MikoCallStatus | null;
  onCloseConfirm: () => void;
  onToast: (message: string, variant?: 'success' | 'error' | 'info') => void;
  onCallFinished?: () => void;
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function getEndReasonToast(reason: MikoCallEndReason): { message: string; variant: 'info' | 'error' } | null {
  switch (reason) {
    case 'limit':
      return {
        message: 'Daily Miko call limit reached. Try again tomorrow.',
        variant: 'info',
      };
    case 'silence':
      return {
        message: 'Call ended due to silence.',
        variant: 'info',
      };
    case 'busy':
      return {
        message: 'Miko is busy right now, please try again in a minute.',
        variant: 'info',
      };
    case 'disabled':
      return {
        message: 'Miko calls are turned off.',
        variant: 'info',
      };
    case 'unavailable':
    case 'error':
      return {
        message: "Couldn't connect to Miko. Please try again.",
        variant: 'error',
      };
    default:
      return null;
  }
}

export function MikoVoiceCallModal({
  confirmOpen,
  callStatus,
  onCloseConfirm,
  onToast,
  onCallFinished,
}: MikoVoiceCallModalProps) {
  const [inCall, setInCall] = useState(false);
  const [agentState, setAgentState] = useState<MikoCallAgentState>('connecting');
  const [currentLang, setCurrentLang] = useState('en');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [remainingAtReady, setRemainingAtReady] = useState<number>(0);
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState<MikoCallCaption[]>([]);

  const controllerRef = useRef<MikoVoiceCallController | null>(null);
  const timerRef = useRef<number | null>(null);
  const inCallRef = useRef(false);

  const stopTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopTimer();
      controllerRef.current?.destroy();
      controllerRef.current = null;
      inCallRef.current = false;
    };
  }, []);

  const handleStartCall = async () => {
    const token = getAuthToken();
    if (!token) {
      onToast("Couldn't connect to Miko. Please try again.", 'error');
      onCloseConfirm();
      return;
    }

    onCloseConfirm();
    setInCall(true);
    inCallRef.current = true;
    setAgentState('connecting');
    setCurrentLang('en');
    setElapsedSeconds(0);
    setRemainingAtReady(callStatus?.remainingSeconds ?? 600);
    setMuted(false);
    setCaptions([]);
    stopTimer();

    try {
      const controller = await startMikoVoiceCallSession({
        token,
        initialPitchEn: callStatus?.pitchEn ?? 1.12,
        initialPitchOther: callStatus?.pitchOther ?? 1.06,
        callbacks: {
          onReady: ({ remainingSeconds }) => {
            setRemainingAtReady(remainingSeconds);
            setElapsedSeconds(0);
            stopTimer();
            const startedAt = Date.now();
            timerRef.current = window.setInterval(() => {
              setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
            }, 1000);
          },
          onStateChange: (nextState) => {
            setAgentState(nextState);
          },
          onLangChange: (lang) => {
            setCurrentLang(lang || 'en');
          },
          onCaption: (caption) => {
            setCaptions((prev) => [...prev.slice(-1), caption]);
          },
          onEnded: (reason) => {
            stopTimer();
            controllerRef.current = null;
            if (inCallRef.current) {
              inCallRef.current = false;
              setInCall(false);
              const toast = getEndReasonToast(reason);
              if (toast) {
                onToast(toast.message, toast.variant);
              }
              onCallFinished?.();
            }
          },
        },
      });

      if (!inCallRef.current) {
        controller.destroy();
        return;
      }
      controllerRef.current = controller;
    } catch (err) {
      stopTimer();
      controllerRef.current = null;
      inCallRef.current = false;
      setInCall(false);
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        onToast('Microphone permission is required to call Miko.', 'error');
      } else {
        onToast("Couldn't connect to Miko. Please try again.", 'error');
      }
    }
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    controllerRef.current?.setMuted(nextMuted);
  };

  const handleEndCall = () => {
    stopTimer();
    const ctrl = controllerRef.current;
    controllerRef.current = null;
    inCallRef.current = false;
    setInCall(false);
    if (ctrl) {
      ctrl.hangup();
    }
    onCallFinished?.();
  };

  const dailyMinutes = callStatus?.dailyMinutes ?? 10;
  const confirmRemainingMins = callStatus
    ? Math.max(0, Math.ceil(callStatus.remainingSeconds / 60))
    : 10;
  const activeRemainingSecs = Math.max(0, remainingAtReady - elapsedSeconds);
  const activeRemainingMins =
    dailyMinutes === 0 ? null : Math.max(0, Math.ceil(activeRemainingSecs / 60));

  const statusText =
    agentState === 'connecting'
      ? 'Connecting…'
      : agentState === 'speaking'
        ? 'Miko is speaking…'
        : agentState === 'thinking'
          ? 'Thinking…'
          : 'Listening…';

  if (inCall) {
    return (
      <div
        className="fixed inset-0 z-50 bg-[#0B141A] text-white flex flex-col justify-between px-6 py-[max(2.25rem,env(safe-area-inset-top))] pb-[max(2.25rem,env(safe-area-inset-bottom))] select-none"
        role="dialog"
        aria-modal="true"
        aria-label="Call with Miko"
      >
        {/* Top metadata */}
        <div className="flex flex-col items-center gap-2 pt-2">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-white/10 text-xs font-mono tracking-wide text-emerald-300">
            <span
              className={`w-2 h-2 rounded-full ${
                agentState === 'connecting'
                  ? 'bg-amber-400 animate-pulse'
                  : 'bg-[#00A884] animate-pulse'
              }`}
            />
            <span>{currentLang.toUpperCase()}</span>
          </div>
          <p className="text-xs text-slate-300 font-mono">
            {formatTimer(elapsedSeconds)}
            {activeRemainingMins !== null
              ? ` · ${activeRemainingMins} min left today`
              : ' · Unlimited today'}
          </p>
        </div>

        {/* Center Avatar + Name + Live Captions */}
        <div className="flex flex-col items-center text-center gap-5 my-auto max-w-md w-full mx-auto">
          <div className="relative flex items-center justify-center">
            {agentState === 'speaking' && (
              <>
                <span className="absolute -inset-4 rounded-full bg-[#00A884]/25 animate-ping" />
                <span className="absolute -inset-2 rounded-full ring-2 ring-[#00A884]/80" />
              </>
            )}
            <img
              src="/buddy/avatar.jpg"
              alt="Miko"
              className="relative w-32 h-32 rounded-full object-cover ring-4 ring-[#00A884]/60 shadow-2xl bg-[#202C33]"
            />
          </div>

          <div className="space-y-1">
            <h2 className="text-3xl font-display font-bold tracking-tight text-white">Miko</h2>
            <p className="text-sm font-medium text-[#00A884]">{statusText}</p>
          </div>

          {captions.length > 0 && (
            <div className="w-full rounded-2xl bg-white/[0.06] border border-white/10 px-4 py-3 space-y-2 text-left">
              {captions.map((line) => (
                <p
                  key={line.id}
                  dir="auto"
                  className={`text-xs leading-relaxed ${
                    line.role === 'assistant' ? 'text-emerald-200 font-medium' : 'text-slate-300'
                  }`}
                >
                  <span className="font-semibold text-white/80 mr-1.5">
                    {line.role === 'assistant' ? 'Miko:' : 'You:'}
                  </span>
                  {line.content}
                </p>
              ))}
            </div>
          )}
        </div>

        {/* Bottom Controls: Mute + End */}
        <div className="flex items-center justify-center gap-10 pb-2">
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
            className="flex flex-col items-center gap-2 focus:outline-none group"
          >
            <span
              className={`w-16 h-16 rounded-full flex items-center justify-center transition-colors shadow-lg ${
                muted
                  ? 'bg-white text-[#0B141A]'
                  : 'bg-[#202C33] text-white hover:bg-[#2a3942]'
              }`}
            >
              {muted ? <MicOff className="w-7 h-7" /> : <Mic className="w-7 h-7" />}
            </span>
            <span className="text-xs text-slate-300 font-medium">
              {muted ? 'Unmute' : 'Mute'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleEndCall}
            aria-label="End call"
            className="flex flex-col items-center gap-2 focus:outline-none group"
          >
            <span className="w-16 h-16 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center transition-colors shadow-lg active:scale-95">
              <PhoneOff className="w-7 h-7" />
            </span>
            <span className="text-xs text-slate-300 font-medium">End</span>
          </button>
        </div>
      </div>
    );
  }

  if (!confirmOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center sm:p-4"
      onClick={onCloseConfirm}
      role="dialog"
      aria-modal="true"
      aria-label="Call Miko"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-sm rounded-t-[28px] sm:rounded-[28px] bg-[#0B141A] text-white border border-white/10 shadow-2xl p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            <img
              src="/buddy/avatar.jpg"
              alt="Miko"
              className="w-12 h-12 rounded-full object-cover ring-2 ring-[#00A884]/70 bg-[#202C33] shrink-0"
            />
            <div className="min-w-0">
              <h3 className="text-lg font-display font-bold text-white">Call Miko</h3>
              <p className="text-xs text-slate-300 mt-0.5">
                {dailyMinutes === 0
                  ? 'Unlimited min left today · Speak in any language'
                  : `${confirmRemainingMins} min left today · Speak in any language`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCloseConfirm}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/15 flex items-center justify-center text-slate-300 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-3 pt-1">
          <button
            type="button"
            onClick={onCloseConfirm}
            className="flex-1 py-3 rounded-2xl bg-[#202C33] hover:bg-[#2a3942] text-sm font-semibold text-slate-200 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleStartCall()}
            className="flex-1 py-3 rounded-2xl bg-[#00A884] hover:bg-[#009474] text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors active:scale-[0.98]"
          >
            <Phone className="w-4 h-4" />
            Call
          </button>
        </div>
      </div>
    </div>
  );
}
