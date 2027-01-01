export declare const GD: {
  identify(ids: number[], level: number): Array<{
    type: string;
    main: number;
    ids: number[];
    extra?: number;
    tier: number;
    value: number;
  }>;
};

export declare const GDHyper: {
  setWeights(obj: unknown): unknown;
  isReady(): boolean;
  ranked(view: unknown, skill?: number, rng?: () => number): {
    ranked: Array<{ m: { type: string; main: number; ids: number[]; extra?: number; tier: number; value: number } | null; q?: number; qCRN?: number }>;
  };
  choose(view: unknown, skill?: number, rng?: () => number): {
    type: string;
    main: number;
    ids: number[];
    extra?: number;
    tier: number;
    value: number;
  } | null;
  gift(hand: number[], level: number, candIds: number[]): number;
};

export declare const Coach: {
  choose(view: unknown, skill?: number, rng?: () => number): {
    type: string;
    main: number;
    ids: number[];
    extra?: number;
    tier: number;
    value: number;
  } | null;
  gift(hand: number[], level: number, candIds: number[]): number;
};
