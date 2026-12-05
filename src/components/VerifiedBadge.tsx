import React from 'react';
import type { VerificationBadge } from '../types/index.ts';

interface VerifiedBadgeProps {
  badge?: VerificationBadge | null;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

export function VerifiedBadge({ badge, size = 'sm', className = '' }: VerifiedBadgeProps) {
  if (!badge || badge === 'none') return null;

  const px = size === 'xs' ? 14 : size === 'md' ? 18 : 16;
  const isGold = badge === 'gold';
  const label = isGold ? 'Gold Verified Account' : 'Green Verified Account';

  return (
    <span
      title={label}
      aria-label={label}
      className={`inline-flex items-center justify-center shrink-0 align-middle ${className}`}
    >
      <svg
        width={px}
        height={px}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          d="M12 1.75L14.66 3.56L17.83 3.24L19.04 6.21L21.84 7.77L21.18 10.91L22.65 13.75L20.41 16.05L20.23 19.24L17.13 20.06L15.17 22.61L12 21.52L8.83 22.61L6.87 20.06L3.77 19.24L3.59 16.05L1.35 13.75L2.82 10.91L2.16 7.77L4.96 6.21L6.17 3.24L9.34 3.56L12 1.75Z"
          fill={isGold ? '#F59E0B' : '#00A884'}
        />
        <path
          d="M8.5 12.25L10.85 14.6L15.75 9.7"
          stroke="#FFFFFF"
          strokeWidth="2.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
