import React from "react";

export function ParachuteLogo({ className = "h-8 w-8" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      role="img"
      aria-label="Parachute logo"
    >
      <path
        d="M10 31C10 17.5 19.8 8 32 8C44.2 8 54 17.5 54 31C48.5 28.4 43 28.4 38 31C34 28.6 30 28.6 26 31C21 28.4 15.5 28.4 10 31Z"
        className="fill-emerald-500 stroke-emerald-700 dark:stroke-emerald-400"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path
        d="M23 11C21.5 17 21 24 26 31M41 11C42.5 17 43 24 38 31M32 8V29"
        className="stroke-emerald-50/80"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M12 31L27 45M26 31L30 45M38 31L34 45M52 31L37 45"
        className="stroke-emerald-600 dark:stroke-emerald-400"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <rect
        x="24"
        y="44"
        width="16"
        height="12"
        rx="5"
        className="fill-slate-900 dark:fill-slate-950 stroke-emerald-600 dark:stroke-emerald-400"
        strokeWidth="2.4"
      />
      <circle cx="32" cy="50" r="2.2" className="fill-emerald-400" />
    </svg>
  );
}

export const NightwatchLogo = ParachuteLogo;
