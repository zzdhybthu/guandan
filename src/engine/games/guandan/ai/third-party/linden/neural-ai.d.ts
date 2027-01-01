export function loadNet(json: unknown): unknown;
export function chooseNeural(
  net: unknown,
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
