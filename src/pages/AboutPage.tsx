import React from 'react';
import { Lock, Shield, Server, HeartHandshake } from 'lucide-react';
import { Navbar } from '../components/Navbar.tsx';
import { Footer } from '../components/Footer.tsx';
import { TelegramIcon } from '../components/TelegramIcon.tsx';

interface AboutPageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onPopToRoot?: (root?: string) => void;
}

export function AboutPage({ onNavigate, onPopToRoot }: AboutPageProps) {
  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/about" />

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-12 space-y-10">
        <div className="space-y-3">
          <h1 className="text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-white">
            About p2p chats
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed">
            Connect. Chat. Share. p2p chats is an original, privacy-focused one-to-one messaging web
            application designed for straightforward, encrypted personal communication across desktop
            and mobile browsers.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#111B21] space-y-2.5">
            <div className="flex items-center gap-2 text-[#00A884] font-semibold text-sm">
              <Lock className="w-4 h-4" />
              End-to-End Encryption Architecture
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Every device generates an ECDH P-256 identity key pair in the browser using the standard
              Web Crypto API. Shared secrets are derived via HKDF-SHA256 and used with AES-256-GCM
              authenticated encryption for both text messages and file attachments before upload.
            </p>
          </div>

          <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#111B21] space-y-2.5">
            <div className="flex items-center gap-2 text-[#00A884] font-semibold text-sm">
              <Shield className="w-4 h-4" />
              Seamless Multi-Device Key Sync
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              p2p chats never exposes plaintext private keys to the server. When you register or
              sign in, your encryption identity key is automatically wrapped client-side so you can
              access your chats smoothly across browsers and devices without extra setup.
            </p>
          </div>

          <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#111B21] space-y-2.5">
            <div className="flex items-center gap-2 text-[#00A884] font-semibold text-sm">
              <Server className="w-4 h-4" />
              Free-Tier Transparency
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Built strictly on free-tier infrastructure and open-source standards (Supabase Free Plan
              schema & RLS ready, 5 MB max encrypted attachment size, no paid APIs or subscriptions).
            </p>
          </div>

          <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#111B21] space-y-2.5">
            <div className="flex items-center gap-2 text-[#00A884] font-semibold text-sm">
              <HeartHandshake className="w-4 h-4" />
              Creator Attribution
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Created by{' '}
              <a
                href="https://t.me/moscow_bunny"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-semibold text-[#00A884] hover:underline align-middle"
              >
                <TelegramIcon className="w-4 h-4 shrink-0" />
                <span>@moscow_bunny</span>
              </a>
              . Reach out on Telegram via the clickable handle above. Creator attribution is strictly
              informational and holds no automatic admin privileges.
            </p>
          </div>
        </div>
      </main>

      <Footer onNavigate={onNavigate} />
    </div>
  );
}
