import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCheck,
  FileLock2,
  Fingerprint,
  KeyRound,
  Lock,
  MessageSquare,
  Moon,
  PhoneCall,
  ShieldCheck,
  Smartphone,
  Sun,
  UserPlus,
} from 'lucide-react';
import { Navbar } from '../components/Navbar.tsx';
import { Footer } from '../components/Footer.tsx';
import { useTheme } from '../context/ThemeContext.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface LandingPageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onPopToRoot?: (root?: string) => void;
}

type HeroPreviewTab = 'chat' | 'call' | 'keys';

function PeerMeshCanvas({ isDark }: { isDark: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let width = 0;
    let height = 0;

    interface PeerNode {
      x: number;
      y: number;
      vx: number;
      vy: number;
      r: number;
    }

    const nodes: PeerNode[] = [];

    const resize = () => {
      const parent = canvas.parentElement;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = parent ? parent.clientWidth : window.innerWidth;
      height = parent ? parent.clientHeight : 640;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (nodes.length === 0) {
        const count = width < 640 ? 18 : 30;
        for (let i = 0; i < count; i += 1) {
          nodes.push({
            x: Math.random() * width,
            y: Math.random() * height,
            vx: (Math.random() - 0.5) * 0.28,
            vy: (Math.random() - 0.5) * 0.28,
            r: 1.5 + Math.random() * 1.5,
          });
        }
      }
    };

    const drawFrame = () => {
      ctx.clearRect(0, 0, width, height);
      const maxDist = width < 640 ? 120 : 165;

      for (let i = 0; i < nodes.length; i += 1) {
        const a = nodes[i];
        if (!prefersReduced) {
          a.x += a.vx;
          a.y += a.vy;
          if (a.x < 0 || a.x > width) a.vx *= -1;
          if (a.y < 0 || a.y > height) a.vy *= -1;
        }

        for (let j = i + 1; j < nodes.length; j += 1) {
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy);
          if (dist < maxDist) {
            const alpha = (1 - dist / maxDist) * (isDark ? 0.22 : 0.14);
            ctx.strokeStyle = `rgba(0, 168, 132, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }

        ctx.fillStyle = isDark ? 'rgba(52, 211, 153, 0.48)' : 'rgba(0, 168, 132, 0.42)';
        ctx.beginPath();
        ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (!prefersReduced) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    resize();
    drawFrame();
    window.addEventListener('resize', resize, { passive: true });
    return () => {
      window.removeEventListener('resize', resize);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isDark]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute inset-0 w-full h-full pointer-events-none"
    />
  );
}

export function LandingPage({ onNavigate, onPopToRoot }: LandingPageProps) {
  const { theme, toggleTheme } = useTheme();
  const { user } = useAuth();
  const [previewTab, setPreviewTab] = useState<HeroPreviewTab>('chat');
  const isDark = theme === 'dark';

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F9FC] dark:bg-[#05080D] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/" />

      <main className="flex-1">
        {/* Keet-Inspired Dark Obsidian + Glassmorphic Peer Hero */}
        <section className="relative overflow-hidden border-b border-slate-200/80 dark:border-white/[0.07]">
          {/* Ambient radial glow + subtle peer network mesh */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-28 left-1/2 -translate-x-1/2 w-[900px] h-[520px] rounded-full opacity-55 dark:opacity-45 blur-[130px]"
            style={{
              background:
                'radial-gradient(circle at 40% 45%, rgba(0, 168, 132, 0.28), rgba(14, 165, 233, 0.14) 55%, transparent 75%)',
            }}
          />
          <PeerMeshCanvas isDark={isDark} />

          <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 pt-12 pb-16 lg:pt-20 lg:pb-24">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
              {/* Left Proposition & Conversion Controls */}
              <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
                <div className="flex flex-wrap items-center gap-2.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <span>One-to-One Encrypted</span>
                  <span aria-hidden="true">·</span>
                  <span>Device-Held Keys</span>
                  <span aria-hidden="true">·</span>
                  <span>Zero Central Knowledge</span>
                </div>

                <h1
                  className="font-display font-bold tracking-tight text-slate-900 dark:text-white leading-[1.06]"
                  style={{ fontSize: 'clamp(2.25rem, 4.2vw, 3.65rem)', textWrap: 'balance' }}
                >
                  The private chat app built to know nothing about you.
                </h1>

                <p className="text-base sm:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                  Connect directly one-to-one with real-time messaging, voice calling, and encrypted media.
                  Every message and file is sealed on your device before it ever leaves your browser.
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => onNavigate(user ? '/chats' : '/register')}
                    className="px-6 py-3 text-sm font-semibold text-white bg-[#00A884] hover:bg-[#008f70] rounded-xl shadow-[0_10px_28px_-8px_rgba(0,168,132,0.6)] transition-all inline-flex items-center gap-2 min-h-[44px] whitespace-nowrap shrink-0"
                  >
                    <span>{user ? 'Open Your Chats' : 'Create Free Account'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => onNavigate(user ? '/search' : '/login')}
                    className="px-5 py-3 text-sm font-semibold rounded-xl border border-slate-300/90 dark:border-white/[0.14] bg-white/75 dark:bg-white/[0.04] backdrop-blur-md text-slate-800 dark:text-slate-100 hover:bg-white dark:hover:bg-white/[0.08] transition-colors min-h-[44px] whitespace-nowrap shrink-0"
                  >
                    {user ? 'Find Users' : 'Sign In'}
                  </button>

                  <button
                    type="button"
                    onClick={toggleTheme}
                    aria-label="Toggle Light and Dark mode"
                    className="p-3 rounded-xl border border-slate-300/90 dark:border-white/[0.14] bg-white/75 dark:bg-white/[0.04] backdrop-blur-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-white/[0.08] min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0"
                  >
                    {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                  </button>
                </div>

                <div className="pt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Smartphone className="w-3.5 h-3.5 text-[#00A884]" />
                    <span>Android, iOS & Desktop Web</span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[#00A884]" />
                    <span>No phone number required</span>
                  </span>
                </div>
              </div>

              {/* Right Interactive Glassmorphism P2P Preview Deck */}
              <div className="lg:col-span-6 flex items-stretch">
                <div className="w-full rounded-3xl border border-slate-200/90 dark:border-white/[0.1] bg-white/80 dark:bg-[#0C121B]/80 backdrop-blur-2xl shadow-[0_24px_70px_-20px_rgba(0,0,0,0.2)] dark:shadow-[0_30px_90px_-24px_rgba(0,0,0,0.85)] p-5 sm:p-6 flex flex-col justify-between gap-5">
                  {/* Window Header + Interactive Mode Switch */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200/80 dark:border-white/[0.08]">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-slate-300 dark:bg-white/20" />
                      <span className="w-2.5 h-2.5 rounded-full bg-slate-300 dark:bg-white/20" />
                      <span className="w-2.5 h-2.5 rounded-full bg-[#00A884]" />
                      <span className="ml-2 text-xs font-mono font-medium text-slate-600 dark:text-slate-300">
                        p2p-session.e2ee
                      </span>
                    </div>

                    <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-white/[0.06] border border-slate-200/70 dark:border-white/[0.08]">
                      {(
                        [
                          { id: 'chat', label: 'Chat' },
                          { id: 'call', label: 'Voice' },
                          { id: 'keys', label: 'Keys' },
                        ] as { id: HeroPreviewTab; label: string }[]
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setPreviewTab(tab.id)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[32px] ${
                            previewTab === tab.id
                              ? 'bg-white dark:bg-[#162130] text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Interactive Preview Body */}
                  {previewTab === 'chat' && (
                    <div className="space-y-4 flex-1 flex flex-col justify-center py-1">
                      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 px-1">
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          @alex_mercer · Direct Room
                        </span>
                        <span className="font-mono tabular-nums inline-flex items-center gap-1 text-[#00A884]">
                          <Lock className="w-3 h-3" />
                          AES-256-GCM
                        </span>
                      </div>

                      <div className="space-y-3">
                        <div className="max-w-[85%] rounded-2xl rounded-tl-md px-4 py-3 bg-slate-100 dark:bg-[#131C28] border border-slate-200/80 dark:border-white/[0.07]">
                          <p className="text-sm text-slate-800 dark:text-slate-100 leading-relaxed">
                            Sent the signed archive. Everything encrypted locally before upload.
                          </p>
                          <p className="mt-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            release-keys.pdf · 2.4 MB · Verified
                          </p>
                        </div>

                        <div className="ml-auto max-w-[85%] rounded-2xl rounded-tr-md px-4 py-3 bg-[#00A884] text-white shadow-[0_8px_24px_-10px_rgba(0,168,132,0.55)]">
                          <p className="text-sm leading-relaxed">
                            Received and decrypted on my device. Fingerprint matches on both ends.
                          </p>
                          <div className="mt-1.5 flex items-center justify-end gap-1.5 text-[11px] font-mono tabular-nums text-emerald-50/90">
                            <span>23:44</span>
                            <CheckCheck className="w-3.5 h-3.5" />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {previewTab === 'call' && (
                    <div className="flex-1 flex flex-col items-center justify-center text-center py-6 space-y-4">
                      <div className="w-16 h-16 rounded-2xl bg-[#00A884]/15 border border-[#00A884]/30 flex items-center justify-center text-[#00A884]">
                        <PhoneCall className="w-7 h-7" />
                      </div>
                      <div className="space-y-1">
                        <p className="text-base font-display font-semibold text-slate-900 dark:text-white">
                          Peer-to-Peer Voice Channel
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-400 max-w-sm leading-relaxed">
                          Direct WebRTC DTLS-SRTP audio routing with TURN relay resilience when behind strict NATs.
                        </p>
                      </div>
                      <div className="flex items-center gap-3 pt-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        <span>DTLS-SRTP</span>
                        <span aria-hidden="true">·</span>
                        <span>Opus 48kHz</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#00A884]">Encrypted</span>
                      </div>
                    </div>
                  )}

                  {previewTab === 'keys' && (
                    <div className="flex-1 flex flex-col justify-center space-y-3.5 py-2">
                      <div className="flex items-center gap-3">
                        <div className="p-2.5 rounded-xl bg-[#00A884]/12 text-[#00A884]">
                          <Fingerprint className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-slate-900 dark:text-white">
                            Local Identity Key Pair
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Stored in browser IndexedDB · Wrapped with PBKDF2-SHA256
                          </p>
                        </div>
                      </div>
                      <div className="p-3.5 rounded-xl bg-slate-100/90 dark:bg-[#090E16] border border-slate-200 dark:border-white/[0.08] font-mono text-xs tabular-nums tracking-wider text-slate-700 dark:text-emerald-300 leading-relaxed break-all">
                        75AA 67B3 BE0D AA2A 991A A5A3 BBED D02D
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                        Verify safety numbers out-of-band with any contact to guarantee zero interception.
                      </p>
                    </div>
                  )}

                  {/* Bottom Interactive Quick Action */}
                  <div className="pt-4 border-t border-slate-200/80 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {user ? `Signed in as @${user.username}` : 'Ready in 10 seconds with a username'}
                    </span>
                    <button
                      type="button"
                      onClick={() => onNavigate(user ? '/chats' : '/register')}
                      className="text-xs font-semibold text-[#00A884] hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[32px]"
                    >
                      <span>{user ? 'Go to workspace' : 'Generate your keys'}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* 4-column Architectural Guarantees Row */}
            <div className="mt-14 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 border-t border-slate-200/80 dark:border-white/[0.08] pt-10">
              <div className="space-y-1.5">
                <p className="font-mono text-sm font-semibold text-[#00A884]">ECDH P-256 + AES-256-GCM</p>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Genuine Device E2EE</p>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Private keys remain in your browser IndexedDB. Servers see ciphertext only.
                </p>
              </div>
              <div className="space-y-1.5">
                <p className="font-mono text-sm font-semibold text-[#00A884]">1-to-1 Direct Rooms</p>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Zero Group Noise</p>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Connect cleanly via @username, User ID, or private invite link with no clutter.
                </p>
              </div>
              <div className="space-y-1.5">
                <p className="font-mono text-sm font-semibold text-[#00A884]">Encrypted File Vault</p>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Media & Documents</p>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Chunked client-side AES-256-GCM encryption for images, PDFs, EPUBs, and archives.
                </p>
              </div>
              <div className="space-y-1.5">
                <p className="font-mono text-sm font-semibold text-[#00A884]">Server-Enforced Rules</p>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Granular Privacy</p>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Control photo visibility, online presence, last seen, read receipts, and blocking.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Bento */}
        <section className="bg-slate-100/70 dark:bg-[#090E16] py-16 border-b border-slate-200/80 dark:border-white/[0.07]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
            <div className="max-w-2xl space-y-2">
              <h2
                className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-white"
                style={{ textWrap: 'balance' }}
              >
                Privacy by architecture, not by promise
              </h2>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300">
                Built for desktop browsers, tablets, iOS WebApp, and native Android without giving up control.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="md:col-span-2 p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C] border border-slate-200 dark:border-white/[0.08] space-y-4">
                <div className="flex items-center gap-3 text-[#00A884]">
                  <MessageSquare className="w-5 h-5" />
                  <h3 className="font-display font-semibold text-lg text-slate-900 dark:text-white">
                    01. Real-Time One-to-One Messaging & Copy Entire Chat
                  </h3>
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Instant WebSocket delivery with live typing indicators, sent, delivered, and read ticks,
                  message replies, inline editing, delete for yourself or everyone, and one-click transcript export.
                </p>
              </div>

              <div className="p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C] border border-slate-200 dark:border-white/[0.08] space-y-4">
                <div className="flex items-center gap-3 text-[#00A884]">
                  <UserPlus className="w-5 h-5" />
                  <h3 className="font-display font-semibold text-lg text-slate-900 dark:text-white">
                    02. Three-Way Discovery
                  </h3>
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Find contacts by @username, unique User ID, or personal invite links with profile previews and block protection.
                </p>
              </div>

              <div className="p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C] border border-slate-200 dark:border-white/[0.08] space-y-4">
                <div className="flex items-center gap-3 text-[#00A884]">
                  <FileLock2 className="w-5 h-5" />
                  <h3 className="font-display font-semibold text-lg text-slate-900 dark:text-white">
                    03. Encrypted Attachments
                  </h3>
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Images, EPUBs, documents, archives, and packages are encrypted client-side with AES-256-GCM before upload.
                </p>
              </div>

              <div className="p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C] border border-slate-200 dark:border-white/[0.08] space-y-4">
                <div className="flex items-center gap-3 text-[#00A884]">
                  <ShieldCheck className="w-5 h-5" />
                  <h3 className="font-display font-semibold text-lg text-slate-900 dark:text-white">
                    04. Server-Enforced Privacy
                  </h3>
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Enforce photo visibility, online presence, last seen, read receipts, private accounts, and chat locks.
                </p>
              </div>

              <div className="p-6 sm:p-8 rounded-2xl bg-white dark:bg-[#0D131C] border border-slate-200 dark:border-white/[0.08] space-y-4">
                <div className="flex items-center gap-3 text-[#00A884]">
                  <Lock className="w-5 h-5" />
                  <h3 className="font-display font-semibold text-lg text-slate-900 dark:text-white">
                    05. Multi-Device Key Sync
                  </h3>
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Your identity key is wrapped locally with PBKDF2-SHA256 on sign-in so your chats travel safely across devices.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Bottom Conversion Strip */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 py-16 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-2">
            <h2 className="text-2xl font-display font-bold text-slate-900 dark:text-white">
              Ready to start a private conversation?
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Create your account with a unique username and strong password—no phone number needed.
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate(user ? '/chats' : '/register')}
              className="px-6 py-3 text-sm font-semibold text-white bg-[#00A884] hover:bg-[#008f70] rounded-xl transition-colors min-h-[44px] whitespace-nowrap"
            >
              {user ? 'Go to Chats' : 'Get Started Free'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/about')}
              className="px-5 py-3 text-sm font-medium rounded-xl border border-slate-200 dark:border-white/[0.12] hover:bg-slate-100 dark:hover:bg-white/[0.06] min-h-[44px] whitespace-nowrap"
            >
              Learn More
            </button>
          </div>
        </section>
      </main>

      <Footer onNavigate={onNavigate} />
    </div>
  );
}
