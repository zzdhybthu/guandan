import url from '../models/third-party/tractor-model.json?url';
import type packed from '../models/third-party/tractor-model.json';

let model: typeof packed | undefined;
let pending: Promise<void> | undefined;
export const tractorWeights = () => model;

// Workers receive the model already loaded by the table, once per worker.
export function setTractorWeights(weights: typeof packed) {
  model = weights;
}

export async function preloadTractorWeights(waitMs?: number) {
  if (model) return;
  pending ??= fetch(url).then(async response => {
    if (!response.ok) throw Error('Tractor weights unavailable');
    model = await response.json() as typeof packed;
  }).catch(() => { pending = undefined; });
  if (waitMs === undefined) return pending;
  // Keep loading in the background when a cold connection would consume
  // the decision budget. The ranked-table policy is available immediately.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([pending, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
  } finally { clearTimeout(timer); }
}
