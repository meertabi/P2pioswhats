import React from 'react';

interface TelegramIconProps {
  className?: string;
}

export function TelegramIcon({ className = 'w-4 h-4' }: TelegramIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="11" fill="#229ED9" />
      <path
        d="M16.95 7.42L14.78 17.64C14.62 18.37 14.19 18.55 13.59 18.2L10.31 15.78L8.73 17.3C8.55 17.48 8.4 17.63 8.06 17.63L8.29 14.29L14.37 8.8C14.63 8.57 14.31 8.44 13.96 8.67L6.45 13.4L3.21 12.39C2.51 12.17 2.49 11.69 3.36 11.35L16.02 6.47C16.61 6.26 17.12 6.61 16.95 7.42Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}
