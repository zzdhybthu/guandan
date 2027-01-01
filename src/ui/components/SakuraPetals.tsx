import React, { useMemo } from 'react';
import { runtimeRandom } from '../../engine/core/random';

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
      left: `${(2 + runtimeRandom() * 94).toFixed(2)}%`,
      size: 9 + Math.floor(runtimeRandom() * 11),
      duration: `${(12 + runtimeRandom() * 14).toFixed(2)}s`,
      delay: `${-(runtimeRandom() * 22).toFixed(2)}s`,
      opacity: Number((0.24 + runtimeRandom() * 0.3).toFixed(2)),
      color: colors[Math.floor(runtimeRandom() * colors.length)],
      isHex: runtimeRandom() >= 0.5,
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
