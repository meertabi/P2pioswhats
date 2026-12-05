import React from 'react';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  onClick?: () => void;
}

export function BrandLogo({ size = 'md', showWordmark = true, onClick }: BrandLogoProps) {
  const iconSizes = {
    sm: 'w-8 h-8',
    md: 'w-9 h-9',
    lg: 'w-12 h-12',
  };
  const textSizes = {
    sm: 'text-base',
    md: 'text-lg',
    lg: 'text-2xl',
  };

  const content = (
    <span
      className={`inline-flex items-center ${
        size === 'sm' ? 'gap-2' : 'gap-2.5'
      } whitespace-nowrap min-w-0 max-w-full`}
    >
      <svg
        viewBox="0 0 64 64"
        fill="none"
        className={`${iconSizes[size]} shrink-0 drop-shadow-xs`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="brandBg" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#05C49B" />
            <stop offset="52%" stopColor="#00A884" />
            <stop offset="100%" stopColor="#006E58" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#brandBg)" />
        <rect
          x="2.8"
          y="2.8"
          width="58.4"
          height="58.4"
          rx="14.2"
          stroke="#FFFFFF"
          strokeOpacity="0.2"
          strokeWidth="1.2"
        />
        <path
          d="M22.5 16H41.5C46.7 16 51 20.3 51 25.5V37.5C51 42.7 46.7 47 41.5 47H28L17.8 52.2C16.9 52.6 16 52 16 51.1V41.7C14.3 39.8 13 37.3 13 34.6V25.5C13 20.3 17.3 16 22.5 16Z"
          fill="#FFFFFF"
        />
        <path
          d="M27 29V26C27 23.2386 29.2386 21 32 21C34.7614 21 37 23.2386 37 26V29"
          stroke="#008069"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
        <rect x="24" y="28.2" width="16" height="13" rx="3.4" fill="#008069" />
        <path
          d="M28.8 34.8L31.1 37.1L35.5 32.5"
          stroke="#FFFFFF"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {showWordmark && (
        <span
          className={`font-display font-bold tracking-tight text-slate-900 dark:text-white truncate ${textSizes[size]}`}
        >
          p2p chats
        </span>
      )}
    </span>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00A884] rounded-lg"
      >
        {content}
      </button>
    );
  }

  return content;
}
