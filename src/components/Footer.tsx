import React from 'react';
import { BrandLogo } from './BrandLogo.tsx';
import { TelegramIcon } from './TelegramIcon.tsx';

interface FooterProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
}

export function Footer({ onNavigate }: FooterProps) {
  return (
    <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111B21]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
        <div className="space-y-2">
          <BrandLogo size="sm" onClick={() => onNavigate('/', { popToExisting: true })} />
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Connect. Chat. Share. One-to-one end-to-end encrypted messaging.
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400">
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
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-6 text-sm text-slate-600 dark:text-slate-400">
          <button
            type="button"
            onClick={() => onNavigate('/about')}
            className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
          >
            About
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/calculator')}
            className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
          >
            Sale Calculator
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/login')}
            className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/register')}
            className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
          >
            Register
          </button>
        </div>
      </div>
    </footer>
  );
}
