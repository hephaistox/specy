/**
 * Inferred fields (ROADMAP, M15): text a language model writes from the row's other values, after the deterministic
 * pass, pinned in a lock. `specy-synthy/infer` is this module on its own.
 */
export { enrich, enrichPinned, inferenceEstimate, inferenceCells, askInferences, boundBroken } from './enrich.js';
export type { EnrichOptions, EnrichResult, FieldInferences, InferenceCell, InferencePolicy, InferenceReport, InferenceRequest, Inferrer } from './enrich.js';
export { InferenceLock, inferenceKey, printLock } from './lock.js';
export type { LockEntry } from './lock.js';
export { planInferences, placeholdersOf, renderPrompt, readersOf, DEFAULT_POOL } from './plan.js';
export type { InferPlan, InferSource } from './plan.js';
