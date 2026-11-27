import React from "react";

export function NightwatchLogo({ className = "h-8 w-8" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      role="img"
      aria-label="Nightwatch logo"
    >
      <path
        d="M32 5L11 13.5V30.5C11 44.3 19.95 56.1 32 60C44.05 56.1 53 44.3 53 30.5V13.5L32 5Z"
        className="fill-slate-900 dark:fill-slate-950 stroke-emerald-600 dark:stroke-emerald-400"
        strokeWidth="3.4"
        strokeLinejoin="round"
      />
      <path
        d="M37.5 19.5C30.4 19.5 24.7 25.2 24.7 32.3C24.7 39.4 30.4 45.1 37.5 45.1C39.6 45.1 41.55 44.6 43.3 43.7C37.9 42.8 33.8 38.05 33.8 32.3C33.8 26.55 37.9 21.8 43.3 20.9C41.55 20 39.6 19.5 37.5 19.5Z"
        className="fill-emerald-50"
      />
      <circle cx="43.5" cy="24.5" r="2.2" className="fill-emerald-400" />
    </svg>
  );
}
