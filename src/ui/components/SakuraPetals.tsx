import React, { useMemo } from 'react';

interface SakuraPetalsProps {
  count?: number;
}

/**
 * Ambient drifting alchemical crystal hexagons & luminous starlight motes
 * for the Chemical Element Observatory atmosphere of 愚者牌庄.
 */
export const SakuraPetals: React.FC<SakuraPetalsProps> = ({ count = 14 }) => {
  const motes = useMemo(() => {
    const colors = ['#7dd3fc', '#fde68a', '#c4b5fd', '#6ee7b7', '#f9a8d4'];
    return Array.from({ length: count }, (_, i) => ({
      id: i,
      left: `${(i * 7.7 + 4) % 96}%`,
      size: 10 + (i % 4) * 3,
      duration: `${13 + (i % 6) * 2.6}s`,
      delay: `${-(i * 2.1)}s`,
      opacity: 0.28 + (i % 3) * 0.12,
      color: colors[i % colors.length],
      isHex: i % 2 === 0,
    }));
  }, [count]);

  return (
    <div className="fixed inset-0 pointer-events-none overflow-hidden z-[2]">
      {motes.map((m) => (
        <svg
          key={m.id}
          className="sakura-petal"
          width={m.size}
          height={m.size}
          viewBox="0 0 24 24"
          style={{
            left: m.left,
            animationDuration: m.duration,
            animationDelay: m.delay,
            opacity: m.opacity,
          }}
        >
          {m.isHex ? (
            <polygon
              points="12,2 20.6,7 20.6,17 12,22 3.4,17 3.4,7"
              fill="none"
              stroke={m.color}
              strokeWidth="1.6"
            />
          ) : (
            <path
              d="M12 2L14.2 9.8L22 12L14.2 14.2L12 22L9.8 14.2L2 12L9.8 9.8L12 2Z"
              fill={m.color}
            />
          )}
        </svg>
      ))}
    </div>
  );
};
