import React from 'react';

interface SalonEmblemProps {
  className?: string;
}

/**
 * Geometric Alchemical Benzene-Hexagon & Atomic-Orbital Star Crest (zero text).
 */
export const SalonEmblem: React.FC<SalonEmblemProps> = ({ className = 'w-7 h-7' }) => {
  return (
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="salonGold" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fde68a" />
          <stop offset="52%" stopColor="#f4c66c" />
          <stop offset="100%" stopColor="#7dd3fc" />
        </linearGradient>
        <linearGradient id="salonCore" x1="20" y1="18" x2="44" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#e0f2fe" />
          <stop offset="50%" stopColor="#fef3c7" />
          <stop offset="100%" stopColor="#f4c66c" />
        </linearGradient>
      </defs>

      {/* Outer Benzene Hexagon Frame */}
      <polygon
        points="32,4 56,18 56,46 32,60 8,46 8,18"
        stroke="url(#salonGold)"
        strokeWidth="2.4"
        fill="none"
      />
      <polygon
        points="32,10 51,21 51,43 32,54 13,43 13,21"
        stroke="url(#salonGold)"
        strokeWidth="1"
        strokeOpacity="0.45"
        fill="none"
      />

      {/* Crossed Atomic Orbital Ellipses */}
      <ellipse
        cx="32"
        cy="32"
        rx="20"
        ry="8.5"
        transform="rotate(-32 32 32)"
        stroke="url(#salonGold)"
        strokeWidth="1.6"
        strokeOpacity="0.88"
      />
      <ellipse
        cx="32"
        cy="32"
        rx="20"
        ry="8.5"
        transform="rotate(32 32 32)"
        stroke="url(#salonGold)"
        strokeWidth="1.6"
        strokeOpacity="0.88"
      />

      {/* Central Faceted 4-Point Celestial Star */}
      <path
        d="M32 16 L35.8 28.2 L48 32 L35.8 35.8 L32 48 L28.2 35.8 L16 32 L28.2 28.2 Z"
        fill="url(#salonCore)"
      />
      <circle cx="32" cy="32" r="2.6" fill="#0f172a" />

      {/* Orbital Electron Nodes */}
      <circle cx="32" cy="4" r="2.2" fill="#fde68a" />
      <circle cx="56" cy="46" r="2.2" fill="#7dd3fc" />
      <circle cx="8" cy="46" r="2.2" fill="#7dd3fc" />
    </svg>
  );
};
