// Export the current mindmap AppState as a bundled diagram JSON file.
// Run: node scripts/export-diagram.mjs
// Output: examples/diagrams/domain-concept.json
import { buildSync } from 'esbuild';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const result = buildSync({
  entryPoints: ['src/mindmap-data.ts'],
  bundle: false,
  format: 'cjs',
  platform: 'node',
  write: false,
  target: 'node18',
});

const code = result.outputFiles[0].text;
const module = { exports: {} };
new Function('module', 'exports', 'require', code)(module, module.exports, (p) => {
  throw new Error(`unexpected require: ${p}`);
});

const state = module.exports.mindmapAppState;
const file = {
  metamodel: state.metamodels[0],
  model: state.models[0],
  diagram: state.diagrams[0],
};

const outPath = resolve('examples/diagrams/domain-concept.json');
writeFileSync(outPath, JSON.stringify(file, null, 2) + '\n');
console.log(`wrote ${outPath}`);
