export const DEFAULT_WEIGHTS: Record<string, number>;
export function unseenCards(g: unknown, p: number): Array<{ id: string; r: number; s: string }>;
export function chooseExpert(
  g: unknown,
  p: number,
  W?: Record<string, number>,
): {
  type: string;
  ranks: number[];
  value: number;
  bomb: number;
  suit: string | null;
  cards: Array<{ id: string; r: number; s: string }>;
  key: string;
} | null;
export function chooseTributeReturn(
  hand: Array<{ id: string; r: number; s: string }>,
  receivedId: string | null,
  level: number,
): { id: string; r: number; s: string };
