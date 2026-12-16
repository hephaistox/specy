/**
 * Browser entry: everything in `specy-synthy` plus the DuckDB-wasm verifier,
 * the zip archive, the starter scenario and the in-browser caps.
 *
 * `npm run build:browser` bundles this into dist/bundle/synthy.js (an IIFE
 * exposing `window.Synthy`, for pages without a build step such as the Specy
 * app) and dist/bundle/synthy.mjs (ESM). DuckDB's worker and wasm are fetched
 * only when `createBrowserEngine` runs, from jsDelivr unless `bundles` says
 * otherwise; generation itself needs nothing from the network.
 */
export * from './index.js';
export { createBrowserEngine } from './verify/duckdb-browser.js';
export type { BrowserEngineOptions } from './verify/duckdb-browser.js';
export { zipStore, crc32 } from './emit/zip.js';
export type { ZipEntry } from './emit/zip.js';
export { datasetFiles, datasetBundle, datasetArchive, manifestDocument, questionsSql } from './emit/bundle.js';
export type { OutputFile, BundleOptions, Bundle } from './emit/bundle.js';
export { starterScenario } from './scenario/starter.js';
export type { StarterOptions } from './scenario/starter.js';
export { estimateRows, capsConflict, BROWSER_CAPS } from './engine/estimate.js';
export type { RowEstimate, Caps } from './engine/estimate.js';
