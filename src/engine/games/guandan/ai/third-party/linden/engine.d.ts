export const SUITS: string[];
export function deck(): Array<{ id: string; r: number; s: string }>;
export function strength(r: number, l: number): number;
export function wild(c: { r: number; s: string }, l: number): boolean;
export function moves(
  hand: Array<{ id: string; r: number; s: string }>,
  l: number,
  previous?: unknown,
  exact?: boolean,
): Array<{
  type: string;
  ranks: number[];
  value: number;
  bomb: number;
  suit: string | null;
  cards: Array<{ id: string; r: number; s: string }>;
  as: Array<{ r: number; s: string }>;
  key: string;
}>;
export function chooseAI(
  g: unknown,
  p: number,
  difficulty?: 'easy' | 'normal' | 'hard' | 'expert',
  random?: () => number,
): {
  type: string;
  ranks: number[];
  value: number;
  bomb: number;
  suit: string | null;
  cards: Array<{ id: string; r: number; s: string }>;
  key: string;
} | null;
