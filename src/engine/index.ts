import { GameId } from './core/types';
import { GamePlugin } from './core/registry';
import { GuandanPlugin } from './games/guandan/plugin';
import { GuandanState } from './games/guandan/types';
import { DouDizhuPlugin } from './games/doudizhu/plugin';
import { DouDizhuState } from './games/doudizhu/types';
import { BashifenPlugin } from './games/bashifen/plugin';
import { BashifenState } from './games/bashifen/types';

export type AnyGameState = GuandanState | DouDizhuState | BashifenState;

export const GAME_PLUGINS: Record<GameId, GamePlugin<any>> = {
  guandan: GuandanPlugin,
  doudizhu: DouDizhuPlugin,
  bashifen: BashifenPlugin,
};

export const GAME_LIST: GamePlugin<any>[] = [
  GuandanPlugin,
  DouDizhuPlugin,
  BashifenPlugin,
];

export function getGamePlugin<T extends AnyGameState = AnyGameState>(gameId: GameId): GamePlugin<T> {
  return GAME_PLUGINS[gameId] as GamePlugin<T>;
}
