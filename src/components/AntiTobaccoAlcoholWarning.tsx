import React from 'react';

export function AntiTobaccoAlcoholIcon({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      className={className}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      {/* Outer red prohibition circle */}
      <circle
        cx="24"
        cy="24"
        r="20"
        stroke="#DC2626"
        strokeWidth="4"
        fill="#7F1D1D"
        fillOpacity="0.25"
      />

      {/* Wine/spirit bottle silhouette */}
      <path
        d="M20 14V11.5C20 11.2 20.3 11 20.6 11H22.4C22.7 11 23 11.2 23 11.5V14C24.5 15 25.5 16.7 25.5 18.8V28.5H17.5V18.8C17.5 16.7 18.5 15 20 14Z"
        fill="#FFFFFF"
        fillOpacity="0.95"
      />
      {/* Glass silhouette */}
      <path
        d="M13.5 19.5L16 23.5V28.5H11.5V23.5L14 19.5"
        fill="#FFFFFF"
        fillOpacity="0.85"
      />
      {/* Cigarette silhouette */}
      <rect x="22" y="26.5" width="13" height="3" rx="0.5" fill="#FFFFFF" fillOpacity="0.95" />
      {/* Cigarette filter tip */}
      <rect x="31" y="26.5" width="4" height="3" rx="0.5" fill="#D97706" />

      {/* Red diagonal prohibition slash */}
      <line
        x1="9.8"
        y1="9.8"
        x2="38.2"
        y2="38.2"
        stroke="#DC2626"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

interface AntiTobaccoAlcoholWarningProps {
  ageRating?: string;
  className?: string;
  showAge?: boolean;
  compact?: boolean;
  scalable?: boolean;
}

export const AntiTobaccoAlcoholWarning: React.FC<AntiTobaccoAlcoholWarningProps> = ({
  ageRating = '12+',
  className = '',
  showAge = true,
  compact = false,
  scalable = false,
}) => {
  const cleanAge = ageRating
    ? ageRating.endsWith('+')
      ? ageRating
      : `${ageRating}+`
    : '12+';

  if (scalable) {
    return (
      <div className={`flex flex-col items-end gap-[clamp(0.2rem,0.55cqw,0.65rem)] select-none ${className}`}>
        {showAge && (
          <span className="font-display text-[clamp(1.85rem,4.6cqw,5.25rem)] font-black text-white/95 drop-shadow-[0_3px_10px_rgba(0,0,0,0.95)] tracking-tight leading-[0.88] pr-[0.15cqw]">
            {cleanAge}
          </span>
        )}

        <div className="flex items-center gap-[clamp(0.5rem,1.05cqw,1.2rem)] rounded-[clamp(0.35rem,0.65cqw,0.75rem)] bg-black/75 px-[clamp(0.65rem,1.25cqw,1.45rem)] py-[clamp(0.4rem,0.78cqw,0.9rem)] backdrop-blur-md border border-white/15 shadow-[0_8px_28px_rgba(0,0,0,0.65)]">
          <AntiTobaccoAlcoholIcon className="h-[clamp(1.95rem,3.9cqw,4.4rem)] w-[clamp(1.95rem,3.9cqw,4.4rem)] shrink-0" />
          <div className="text-[clamp(0.5rem,0.98cqw,1.1rem)] font-extrabold uppercase leading-[1.22] tracking-[0.04em] text-white text-left drop-shadow">
            <div>TAMAKI VA ALKOGOL</div>
            <div>MAHSULOTLARINI ISTE’MOL QILISH</div>
            <div>SOG‘LIQ UCHUN ZARARLI!</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex flex-col items-end gap-1 select-none ${className}`}>
      {showAge && (
        <span className="font-sans text-3xl sm:text-4xl font-extrabold text-white/90 drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)] tracking-tight leading-none">
          {cleanAge}
        </span>
      )}

      <div
        className={`flex items-center gap-2 rounded-md bg-black/70 px-2.5 py-1.5 backdrop-blur-sm border border-white/10 shadow-lg ${
          compact ? 'scale-90 origin-bottom-right' : ''
        }`}
      >
        <AntiTobaccoAlcoholIcon className="h-6 w-6 sm:h-7 sm:w-7 shrink-0" />
        <div className="text-[8px] sm:text-[9px] font-bold uppercase leading-tight tracking-wider text-white text-left drop-shadow">
          <div>TAMAKI VA ALKOGOL</div>
          <div>MAHSULOTLARINI ISTE’MOL QILISH</div>
          <div>SOG‘LIQ UCHUN ZARARLI!</div>
        </div>
      </div>
    </div>
  );
};
