import { useEffect, useState } from 'react';

export interface ViewportMetrics {
  width: number;
  height: number;
  /** Portrait or narrow phone (< 768px wide) */
  isMobile: boolean;
  /** Narrow portrait phone (< 640px wide) where 2-row hand layout shines */
  isPortraitPhone: boolean;
  /** Short landscape phone viewport (height < 540px) */
  isCompactHeight: boolean;
}

function readViewport(): ViewportMetrics {
  if (typeof window === 'undefined') {
    return { width: 1440, height: 900, isMobile: false, isPortraitPhone: false, isCompactHeight: false };
  }
  const width = window.innerWidth;
  const height = window.innerHeight;
  return {
    width,
    height,
    isMobile: width < 768,
    isPortraitPhone: width < 640,
    isCompactHeight: height < 540,
  };
}

export function useViewport(): ViewportMetrics {
  const [vp, setVp] = useState<ViewportMetrics>(readViewport);

  useEffect(() => {
    const onResize = () => setVp(readViewport());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  return vp;
}
