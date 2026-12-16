// Mirror src/domain-instance-data.ts as examples/diagrams/domain-instance-sample.json.
// Run from the project root: node scripts/export-domain-instance.mjs
import { buildSync } from 'esbuild';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const result = buildSync({
  entryPoints: ['src/domain-instance-data.ts'],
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

const outPath = resolve('examples/diagrams/domain-instance-sample.json');
writeFileSync(outPath, JSON.stringify(module.exports.domainInstanceSample, null, 2) + '\n');
console.log(`wrote ${outPath}`);
