import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type OrientationPref = 'auto' | 'landscape' | 'portrait';

export interface StagePoint {
  x: number;
  y: number;
}

export interface StageRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ViewportMetrics {
  /** Logical stage width (swapped with height when CSS 90deg rotated) */
  width: number;
  /** Logical stage height */
  height: number;
  /** Physical browser viewport width/height */
  rawWidth: number;
  rawHeight: number;
  /** True when on a phone-sized device (shortest side < 640px or width < 768px) */
  isMobileDevice: boolean;
  /** True when logical stage is narrow (< 768px) */
  isMobile: boolean;
  /** Narrow portrait phone stage (< 640px wide and taller than wide) */
  isPortraitPhone: boolean;
  /** Short landscape phone stage (height < 540px) */
  isCompactHeight: boolean;
  /** True when logical stage is landscape (width > height) */
  isLandscape: boolean;
  /** True when CSS 90deg clockwise rotation is active to display landscape on a vertical phone */
  rotated: boolean;
  /** Current user orientation preference */
  orientationPref: OrientationPref;
  /** Switch between portrait and landscape (works even when OS orientation lock is ON) */
  toggleOrientation: () => void;
  setOrientationPref: (pref: OrientationPref) => void;
  /** Convert browser viewport client coordinates into logical stage coordinates */
  toStagePoint: (clientX: number, clientY: number) => StagePoint;
  /** Convert a DOMRect (viewport coordinates) into logical stage coordinates */
  rectToStage: (rect: DOMRect) => StageRect;
}

const STORAGE_KEY = 'fools_salon_orientation';

function readRawSize(): { rawWidth: number; rawHeight: number } {
  if (typeof window === 'undefined') {
    return { rawWidth: 1440, rawHeight: 900 };
  }
  const vv = window.visualViewport;
  return {
    rawWidth: Math.round(vv?.width ?? window.innerWidth),
    rawHeight: Math.round(vv?.height ?? window.innerHeight),
  };
}

function loadOrientationPref(): OrientationPref {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'landscape' || saved === 'portrait' || saved === 'auto') return saved;
  } catch {
    // ignore
  }
  return 'auto';
}

function computeMetrics(
  rawWidth: number,
  rawHeight: number,
  orientationPref: OrientationPref,
  toggleOrientation: () => void,
  setOrientationPref: (p: OrientationPref) => void,
): ViewportMetrics {
  const shortSide = Math.min(rawWidth, rawHeight);
  const longSide = Math.max(rawWidth, rawHeight);
  const isMobileDevice = shortSide < 640 || (shortSide < 768 && longSide < 1024);

  // Rotate stage 90deg clockwise when user chose Landscape while physically holding phone vertically
  const rotated = isMobileDevice && orientationPref === 'landscape' && rawWidth < rawHeight;

  const width = rotated ? rawHeight : rawWidth;
  const height = rotated ? rawWidth : rawHeight;
  const isLandscape = width > height;
  const isPortraitPhone = width < 640 && height >= width;
  const isCompactHeight = height < 540;
  const isMobile = width < 768;

  const toStagePoint = (clientX: number, clientY: number): StagePoint => {
    if (!rotated) return { x: clientX, y: clientY };
    // Stage is rotated 90deg CW around (0,0) and shifted right by rawWidth:
    // screenX = rawWidth - stageY, screenY = stageX
    return {
      x: clientY,
      y: rawWidth - clientX,
    };
  };

  const rectToStage = (rect: DOMRect): StageRect => {
    if (!rotated) {
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    }
    const left = rect.top;
    const right = rect.bottom;
    const top = rawWidth - rect.right;
    const bottom = rawWidth - rect.left;
    return {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
  };

  return {
    width,
    height,
    rawWidth,
    rawHeight,
    isMobileDevice,
    isMobile,
    isPortraitPhone,
    isCompactHeight,
    isLandscape,
    rotated,
    orientationPref,
    toggleOrientation,
    setOrientationPref,
    toStagePoint,
    rectToStage,
  };
}

const DEFAULT_METRICS: ViewportMetrics = computeMetrics(
  1440,
  900,
  'auto',
  () => {},
  () => {},
);

const ViewportContext = createContext<ViewportMetrics>(DEFAULT_METRICS);

export const ViewportProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [raw, setRaw] = useState(readRawSize);
  const [orientationPref, setPrefState] = useState<OrientationPref>(loadOrientationPref);

  useEffect(() => {
    const onResize = () => setRaw(readRawSize());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
    };
  }, []);

  const setOrientationPref = useCallback((pref: OrientationPref) => {
    setPrefState(pref);
    try {
      localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      // ignore
    }
    // Best-effort native screen orientation lock where supported (e.g. Android PWA/fullscreen)
    try {
      const ori = (screen as unknown as {
        orientation?: { lock?: (mode: string) => Promise<void>; unlock?: () => void };
      }).orientation;
      if (pref === 'landscape') {
        ori?.lock?.('landscape')?.catch(() => {});
      } else if (pref === 'portrait') {
        ori?.lock?.('portrait')?.catch(() => {});
      } else {
        ori?.unlock?.();
      }
    } catch {
      // ignore on browsers that disallow orientation lock
    }
  }, []);

  const toggleOrientation = useCallback(() => {
    const currentlyLandscape =
      (orientationPref === 'landscape' && raw.rawWidth < raw.rawHeight) ||
      raw.rawWidth > raw.rawHeight;
    if (currentlyLandscape) {
      // If physically portrait with CSS rotation, return cleanly to portrait/auto
      setOrientationPref('portrait');
    } else {
      setOrientationPref('landscape');
    }
  }, [orientationPref, raw.rawWidth, raw.rawHeight, setOrientationPref]);

  const metrics = useMemo(
    () => computeMetrics(raw.rawWidth, raw.rawHeight, orientationPref, toggleOrientation, setOrientationPref),
    [raw.rawWidth, raw.rawHeight, orientationPref, toggleOrientation, setOrientationPref],
  );

  return React.createElement(ViewportContext.Provider, { value: metrics }, children);
};

export function useViewport(): ViewportMetrics {
  return useContext(ViewportContext);
}

/**
 * Returns the root stage DOM node (inside the 90°-rotated stage when rotated)
 * so portals never get trapped by backdrop-filter / overflow-hidden ancestors
 * while still rotating seamlessly with the stage.
 */
export function getStageRoot(): HTMLElement {
  if (typeof document === 'undefined') {
    return null as unknown as HTMLElement;
  }
  return document.getElementById('salon-stage-root') ?? document.body;
}
