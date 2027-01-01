declare const api: {
  createPlayer: (opts?: {
    params?: { simWorlds?: number; simTricks?: number; simCands?: number };
  }) => {
    chooseBury(view: unknown): number[];
    chooseLead(view: unknown): number[];
    chooseFollow(view: unknown, info: { lead: number[] }): number[];
  };
};
export = api;
