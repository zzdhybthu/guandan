// Synchronous solvers in Node can use the original call signature. The
// browser conditional export loads this asset when an eight-points table opens.
import model from '../models/third-party/tractor-model.json';

export const tractorWeights = () => model;
export const preloadTractorWeights = async (_waitMs?: number) => { };
