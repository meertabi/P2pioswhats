import React, { useEffect, useState } from 'react';
import {
  Lock,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MoreHorizontal,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Radio,
  ShieldCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useCalls } from '../context/CallContext.tsx';
import { formatCallDuration } from '../lib/callHelpers.ts';
import { popOverlay, pushOverlay } from '../lib/navigation.ts';
import { Avatar } from './Avatar.tsx';
import { VerifiedBadge } from './VerifiedBadge.tsx';

export function CallOverlay() {
  const {
    activeCall,
    callMinimized,
    setCallMinimized,
    speakerSupported,
    acceptIncomingCall,
    rejectIncomingCall,
    endActiveCall,
    toggleMute,
    toggleSpeaker,
  } = useCalls();

  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    setMoreOpen(false);
  }, [activeCall?.callId]);

  useEffect(() => {
    if (!activeCall || callMinimized || activeCall.state === 'incoming') {
      popOverlay('p2p-active-call');
      return;
    }
    pushOverlay('p2p-active-call', () => {
      setCallMinimized(true);
    });
    return () => {
      popOverlay('p2p-active-call');
    };
  }, [activeCall?.callId, activeCall?.state, callMinimized, setCallMinimized]);

  if (!activeCall) return null;

  const isIncoming = activeCall.direction === 'incoming' && activeCall.state === 'incoming';

  const statusText = (() => {
    switch (activeCall.state) {
      case 'initiating':
      case 'calling':
        return 'Calling...';
      case 'ringing':
        return 'Ringing...';
      case 'incoming':
        return 'Incoming voice call';
      case 'connecting':
        return 'Connecting...';
      case 'reconnecting':
        return 'Reconnecting...';
      case 'active':
        return formatCallDuration(activeCall.durationSeconds);
      default:
        return 'Voice call';
    }
  })();

  // Full-screen WhatsApp-style Incoming Voice Call Interface
  if (isIncoming) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Incoming voice call from ${activeCall.peer.displayName}`}
        className="fixed inset-0 z-50 bg-[#0B141A] chat-wallpaper-dark text-white flex flex-col justify-between pt-safe pb-safe"
      >
        {/* Top Identity Header */}
        <div className="px-4 sm:px-6 pt-5 flex flex-col items-center text-center">
          <div className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300 font-medium mb-3">
            <Lock className="w-3 h-3 text-[#00A884]" />
            <span>Voice call · End-to-end encrypted audio</span>
          </div>

          <div className="flex items-center justify-center gap-1.5 max-w-full">
            <h2 className="text-2xl sm:text-3xl font-display font-bold truncate">
              {activeCall.peer.displayName}
            </h2>
            <VerifiedBadge badge={activeCall.peer.verificationBadge} size="sm" />
          </div>
          {activeCall.peer.username ? (
            <p className="text-xs text-slate-400 mt-0.5 truncate">@{activeCall.peer.username}</p>
          ) : null}
          <p className="text-sm text-emerald-300 font-medium mt-1.5 inline-flex items-center gap-1.5">
            <PhoneIncoming className="w-3.5 h-3.5 animate-pulse" />
            {statusText}
          </p>
        </div>

        {/* Center Large Circular Caller Photo */}
        <div className="flex-1 flex flex-col items-center justify-center px-6">
          <div className="relative">
            <span className="absolute -inset-3 rounded-full border-2 border-[#00A884]/45 animate-ping pointer-events-none" />
            <div className="rounded-full p-1.5 ring-2 ring-[#00A884]/60">
              <div className="w-40 h-40 sm:w-48 sm:h-48 rounded-full overflow-hidden bg-slate-800 border border-white/10 flex items-center justify-center shadow-2xl">
                {activeCall.peer.avatarUrl ? (
                  <img
                    src={activeCall.peer.avatarUrl}
                    alt={activeCall.peer.displayName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Avatar
                    src={null}
                    name={activeCall.peer.displayName}
                    size="xl"
                  />
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Accept / Decline Action Dock */}
        <div className="px-6 pb-8 sm:pb-10">
          <div className="max-w-sm mx-auto rounded-3xl bg-[#1F2C33]/92 backdrop-blur-xl border border-white/10 px-8 py-6 shadow-2xl flex items-center justify-around gap-8">
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => void rejectIncomingCall()}
                aria-label="Decline incoming voice call"
                className="w-16 h-16 rounded-full bg-red-600 hover:bg-red-700 active:scale-95 text-white flex items-center justify-center shadow-xl transition"
              >
                <PhoneOff className="w-7 h-7" />
              </button>
              <span className="text-xs font-semibold text-slate-200">Decline</span>
            </div>

            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => void acceptIncomingCall()}
                aria-label="Accept incoming voice call"
                className="w-16 h-16 rounded-full bg-[#00A884] hover:bg-[#008f70] active:scale-95 text-white flex items-center justify-center shadow-xl shadow-emerald-950/50 transition animate-pulse"
              >
                <Phone className="w-7 h-7" />
              </button>
              <span className="text-xs font-semibold text-emerald-300">Accept</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Minimized floating call pill (lets user continue browsing chats while talking)
  if (callMinimized) {
    return (
      <div
        role="dialog"
        aria-label={`Minimized voice call with ${activeCall.peer.displayName}`}
        className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-50 w-[min(330px,calc(100vw-2rem))] rounded-2xl bg-[#182229]/95 backdrop-blur-xl text-white border border-slate-700/80 shadow-2xl px-3.5 py-2.5 flex items-center gap-3"
      >
        <button
          type="button"
          onClick={() => setCallMinimized(false)}
          className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
          aria-label="Expand voice call screen"
        >
          <Avatar
            src={activeCall.peer.avatarUrl}
            name={activeCall.peer.displayName}
            size="sm"
            isOnline={activeCall.peer.isOnline}
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold truncate">{activeCall.peer.displayName}</p>
            <p className="text-[11px] font-mono text-emerald-300 truncate">{statusText}</p>
          </div>
        </button>

        <button
          type="button"
          onClick={toggleMute}
          aria-label={activeCall.muted ? 'Unmute microphone' : 'Mute microphone'}
          className={`p-2 rounded-full min-h-[40px] min-w-[40px] flex items-center justify-center transition-colors ${
            activeCall.muted ? 'bg-amber-500/25 text-amber-200' : 'bg-white/10 hover:bg-white/15'
          }`}
        >
          {activeCall.muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={() => setCallMinimized(false)}
          aria-label="Expand call"
          className="p-2 rounded-full bg-white/10 hover:bg-white/15 min-h-[40px] min-w-[40px] flex items-center justify-center"
        >
          <Maximize2 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => void endActiveCall()}
          aria-label="End voice call"
          className="p-2 rounded-full bg-red-600 hover:bg-red-700 text-white min-h-[40px] min-w-[40px] flex items-center justify-center"
        >
          <PhoneOff className="w-4 h-4" />
        </button>
      </div>
    );
  }

  // Full-screen WhatsApp-inspired dark patterned Voice Calling interface (Ref Image 5, strictly audio-only)
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Voice call with ${activeCall.peer.displayName}`}
      className="fixed inset-0 z-50 bg-[#0B141A] chat-wallpaper-dark text-white flex flex-col justify-between pt-safe pb-safe"
    >
      {/* Top Bar: Minimize button + Peer Identity + Live Call State/Timer */}
      <div className="px-4 sm:px-6 pt-4 flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => setCallMinimized(true)}
          aria-label="Minimize call screen"
          className="w-11 h-11 rounded-full bg-white/10 hover:bg-white/15 backdrop-blur-md flex items-center justify-center text-white transition-colors"
        >
          <Minimize2 className="w-5 h-5" />
        </button>

        <div className="flex flex-col items-center text-center min-w-0 flex-1 pt-0.5">
          <div className="flex items-center justify-center gap-1.5 max-w-full">
            <h2 className="text-xl sm:text-2xl font-display font-bold truncate">
              {activeCall.peer.displayName}
            </h2>
            <VerifiedBadge badge={activeCall.peer.verificationBadge} size="sm" />
          </div>
          <p
            className={`text-sm font-mono mt-0.5 ${
              activeCall.state === 'active'
                ? 'text-emerald-300 font-semibold'
                : activeCall.state === 'reconnecting'
                  ? 'text-amber-300'
                  : 'text-slate-400'
            }`}
          >
            {statusText}
          </p>
          <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-400">
            <Lock className="w-3 h-3 text-[#00A884]" />
            Voice call · End-to-end encrypted audio
          </p>
        </div>

        {/* Spacer for balanced centered header */}
        <div className="w-11 h-11 shrink-0" />
      </div>

      {/* Center Large Circular Avatar */}
      <div className="flex-1 flex flex-col items-center justify-center px-6">
        <div className="relative">
          <div
            className={`rounded-full p-1.5 ${
              activeCall.state === 'active'
                ? 'ring-2 ring-[#00A884]/50'
                : 'ring-2 ring-white/15'
            }`}
          >
            <div className="w-36 h-36 sm:w-44 sm:h-44 rounded-full overflow-hidden bg-slate-800 border border-white/10 flex items-center justify-center shadow-2xl">
              {activeCall.peer.avatarUrl ? (
                <img
                  src={activeCall.peer.avatarUrl}
                  alt={activeCall.peer.displayName}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Avatar
                  src={null}
                  name={activeCall.peer.displayName}
                  size="xl"
                />
              )}
            </div>
          </div>
          {activeCall.muted && (
            <div className="mt-4 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/35 text-amber-200 text-xs font-medium mx-auto">
              <MicOff className="w-3.5 h-3.5" />
              Microphone muted
            </div>
          )}
        </div>
      </div>

      {/* Expandable More Info Drawer (strictly audio call metadata, no video/screen share) */}
      {moreOpen && (
        <div className="mx-4 sm:mx-auto sm:w-full sm:max-w-md mb-3 rounded-2xl bg-[#1C272D]/95 backdrop-blur-xl border border-white/10 p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-white">Voice Call Details</span>
            <button
              type="button"
              onClick={() => setMoreOpen(false)}
              aria-label="Close call details"
              className="p-1 rounded-full hover:bg-white/10 text-slate-300"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center justify-between text-slate-300 py-1 border-t border-white/10">
            <span className="inline-flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-[#00A884]" />
              Media Relay
            </span>
            <span className="font-mono text-white">
              {activeCall.hasTurnRelay ? 'TURN + Free STUN' : 'Direct Free STUN'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-300 py-1 border-t border-white/10">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#00A884]" />
              Call Signaling
            </span>
            <span className="font-mono text-white">
              {activeCall.signalingMode === 'firestore' ? 'Firestore Realtime' : 'Authenticated WS'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-300 py-1 border-t border-white/10">
            <span>Audio Output</span>
            <span className="font-mono text-slate-200">
              {activeCall.speakerEnabled
                ? speakerSupported
                  ? 'Speaker'
                  : 'System Output'
                : 'Default Earpiece'}
            </span>
          </div>
        </div>
      )}

      {/* Bottom Rounded Dark Control Dock — VOICE CONTROLS ONLY (Speaker, Mute, More, End) */}
      <div className="px-4 sm:px-6 pb-5 sm:pb-7">
        <div className="max-w-md mx-auto rounded-3xl bg-[#1F2C33]/92 backdrop-blur-xl border border-white/10 px-5 py-5 shadow-2xl">
          <div className="grid grid-cols-4 gap-3 items-center justify-items-center">
            {/* Speaker Toggle */}
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => void toggleSpeaker()}
                aria-label={activeCall.speakerEnabled ? 'Disable speaker' : 'Enable speaker'}
                className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
                  activeCall.speakerEnabled
                    ? 'bg-white text-slate-900'
                    : 'bg-[#0B141A] hover:bg-white/15 text-white border border-white/10'
                }`}
              >
                {activeCall.speakerEnabled ? (
                  <Volume2 className="w-6 h-6" />
                ) : (
                  <VolumeX className="w-6 h-6" />
                )}
              </button>
              <span className="text-[11px] font-medium text-slate-200">Speaker</span>
            </div>

            {/* Mute Toggle */}
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={activeCall.muted ? 'Unmute microphone' : 'Mute microphone'}
                className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
                  activeCall.muted
                    ? 'bg-white text-slate-900'
                    : 'bg-[#0B141A] hover:bg-white/15 text-white border border-white/10'
                }`}
              >
                {activeCall.muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
              </button>
              <span className="text-[11px] font-medium text-slate-200">
                {activeCall.muted ? 'Unmute' : 'Mute'}
              </span>
            </div>

            {/* More Info */}
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => setMoreOpen((prev) => !prev)}
                aria-label="Call options"
                className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
                  moreOpen
                    ? 'bg-white text-slate-900'
                    : 'bg-[#0B141A] hover:bg-white/15 text-white border border-white/10'
                }`}
              >
                <MoreHorizontal className="w-6 h-6" />
              </button>
              <span className="text-[11px] font-medium text-slate-200">More</span>
            </div>

            {/* End Call */}
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => void endActiveCall()}
                aria-label="End voice call"
                className="w-14 h-14 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center shadow-lg transition-colors"
              >
                <PhoneOff className="w-6 h-6" />
              </button>
              <span className="text-[11px] font-medium text-slate-200">
                {activeCall.state === 'ringing' ||
                activeCall.state === 'calling' ||
                activeCall.state === 'initiating'
                  ? 'Cancel'
                  : 'End'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
