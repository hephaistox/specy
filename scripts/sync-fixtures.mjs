#!/usr/bin/env node
/**
 * Regenerate the parsed example domains the tests run on:
 *   test/fixtures/domains/<name>.domain.json   every .domain under ../specy-skill/examples
 *   examples/orders/orders.domain.json         the orders example, also the README's input
 *
 * Uses the specy-domain parser CLI ($SPECY_DOMAIN_CLI, or the sibling specy-skill
 * checkout, $SPECY_SKILL). Re-run after changing the parser or an example.
 */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skill = process.env.SPECY_SKILL ?? path.resolve(root, '../specy-skill');
const cli = process.env.SPECY_DOMAIN_CLI ?? path.join(skill, 'src/langium/specy-domain/out/cli/index.js');
const out = path.join(root, 'test/fixtures/domains');
if (!existsSync(cli)) {
    console.error(`parser not found at ${cli}; build specy-skill/src/langium/specy-domain or set SPECY_DOMAIN_CLI`);
    process.exit(2);
}
const walk = dir => readdirSync(dir).flatMap(f => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.domain') ? [p] : [];
});
mkdirSync(out, { recursive: true });
let failed = 0;
for (const file of walk(path.join(skill, 'examples')).sort()) {
    const name = path.basename(file, '.domain');
    const r = spawnSync(process.execPath, [cli, 'parse', file, '--strict', '--pretty'], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) {
        console.error(`FAILED ${path.relative(skill, file)}\n${r.stderr.trim()}`);
        failed++;
        continue;
    }
    writeFileSync(path.join(out, `${name}.domain.json`), r.stdout);
    if (name === 'orders') writeFileSync(path.join(root, 'examples/orders/orders.domain.json'), r.stdout);
    console.error(`${name}.domain.json  ←  ${path.relative(skill, file)}`);
}
process.exit(failed ? 1 : 0);
