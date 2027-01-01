export function readRefined(data: { weights: Record<string, number>; net: string }): unknown;
export function chooseRefined(
  ai: unknown,
  g: unknown,
  p: number,
): {
  type: string;
  ranks: number[];
  value: number;
  bomb: number;
  suit: string | null;
  cards: Array<{ id: string; r: number; s: string }>;
  key: string;
} | null;
export function chooseTuned(
  ai: unknown,
  g: unknown,
  p: number,
): {
  type: string;
  ranks: number[];
  value: number;
  bomb: number;
  suit: string | null;
  cards: Array<{ id: string; r: number; s: string }>;
  key: string;
} | null;
