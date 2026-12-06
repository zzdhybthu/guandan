import { GameId } from './types';

export interface ModeStats {
  played: number;
  won: number;
}

export interface CareerStats {
  byMode: Record<GameId, ModeStats>;
  bombsPlayed: number;
  cappuccinoCount: number;
  highestGuandanLevel: number;
}

const STORAGE_KEY = 'sakura_card_salon_career_v1';

const DEFAULT_STATS: CareerStats = {
  byMode: {
    guandan: { played: 0, won: 0 },
    doudizhu: { played: 0, won: 0 },
    bashifen: { played: 0, won: 0 },
  },
  bombsPlayed: 0,
  cappuccinoCount: 0,
  highestGuandanLevel: 2,
};

export function loadCareerStats(): CareerStats {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATS);
    const parsed = JSON.parse(raw) as Partial<CareerStats>;
    return {
      byMode: {
        guandan: parsed.byMode?.guandan ?? { played: 0, won: 0 },
        doudizhu: parsed.byMode?.doudizhu ?? { played: 0, won: 0 },
        bashifen: parsed.byMode?.bashifen ?? { played: 0, won: 0 },
      },
      bombsPlayed: parsed.bombsPlayed ?? 0,
      cappuccinoCount: parsed.cappuccinoCount ?? 0,
      highestGuandanLevel: parsed.highestGuandanLevel ?? 2,
    };
  } catch {
    return structuredClone(DEFAULT_STATS);
  }
}

export function saveCareerStats(stats: CareerStats): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {
    // ignore storage quota errors
  }
}

export function recordMatchOutcome(params: {
  gameId: GameId;
  won: boolean;
  guandanLevel?: number;
}): CareerStats {
  const cur = loadCareerStats();
  cur.byMode[params.gameId].played += 1;
  if (params.won) cur.byMode[params.gameId].won += 1;
  if (params.guandanLevel && params.guandanLevel > cur.highestGuandanLevel) {
    cur.highestGuandanLevel = params.guandanLevel;
  }
  saveCareerStats(cur);
  return cur;
}

export function incrementCareerCounter(field: 'bombsPlayed' | 'cappuccinoCount'): CareerStats {
  const cur = loadCareerStats();
  cur[field] += 1;
  saveCareerStats(cur);
  return cur;
}
