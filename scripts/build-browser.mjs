// Browser bundles of synthy: dist/bundle/synthy.js (IIFE, window.Synthy) for
// pages without a build step, dist/bundle/synthy.mjs (ESM) for everyone else,
// plus the demo page. DuckDB's worker and wasm are not bundled: the engine
// fetches them at verification time (jsDelivr by default, or `bundles`).
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist/bundle');
mkdirSync(out, { recursive: true });
const { version } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

const common = {
    entryPoints: [resolve(root, 'src/browser.ts')],
    bundle: true,
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    sourcemap: true,
    legalComments: 'none',
    logLevel: 'info',
    banner: { js: `/* specy-synthy ${version} — browser bundle */` },
};

await build({ ...common, format: 'iife', globalName: 'Synthy', outfile: resolve(out, 'synthy.js') });
await build({ ...common, format: 'esm', outfile: resolve(out, 'synthy.mjs') });
copyFileSync(resolve(root, 'browser/demo.html'), resolve(out, 'demo.html'));
