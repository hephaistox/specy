#!/usr/bin/env node
/**
 * Regenerate the parsed example domains the tests run on:
 *   test/fixtures/domains/<name>.domain.json   every .domain under ../metamodels/examples
 *   examples/orders/orders.domain.json         the orders example, also the README's input
 *   examples/orders/orders.domain              the orders model, so orders.synth resolves next to it
 *   examples/orders/orders.synth               the orders scenario, copied from metamodels
 *   examples/orders/orders.synth.json          the same scenario parsed by specy-synth
 *   examples/orders/orders.synth.yaml          the same document as YAML (specy-synth parse -f yaml)
 *   examples/orders/bad-quarter.synth          "give me a bad quarter", written by the synth-design skill
 *   examples/orders/catalogue.synth (+ .csv)    a real product catalogue as a given, a locale, distribution hints
 *   examples/orders/rules.synth (+ .json, vocab/) conditional rules, among and grammars, with the grammar files it reads;
 *                                              the JSON copy lets a checkout without the parser read it
 *   examples/orders/links.synth (+ .json, vocab/) realism through references: a copy, a condition and a grammar's `by`
 *                                              through the customer and order references
 *   schema/synth-scenario.schema.json          the scenario document's JSON Schema, owned by metamodels
 *
 * Uses the specy-domain parser CLI ($SPECY_DOMAIN_CLI, or the sibling metamodels
 * checkout, $SPECY_METAMODELS). Re-run after changing the parser or an example.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skill = process.env.SPECY_METAMODELS ?? process.env.SPECY_SKILL ?? path.resolve(root, '../metamodels');
const cli = process.env.SPECY_DOMAIN_CLI ?? path.join(skill, 'src/langium/specy-domain/out/cli/index.js');
const out = path.join(root, 'test/fixtures/domains');
if (!existsSync(cli)) {
    console.error(`parser not found at ${cli}; build metamodels/src/langium/specy-domain or set SPECY_DOMAIN_CLI`);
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
    if (name === 'orders') {
        writeFileSync(path.join(root, 'examples/orders/orders.domain.json'), r.stdout);
        copyFileSync(file, path.join(root, 'examples/orders/orders.domain'));
    }
    console.error(`${name}.domain.json  ←  ${path.relative(skill, file)}`);
}
// The orders scenario: the .synth is the source; its JSON is what specy-synth parses it to.
const synthCli = path.join(path.dirname(cli), 'synth.js');
const synthFile = path.join(skill, 'examples/ecommerce/v2/orders.synth');
if (existsSync(synthCli) && existsSync(synthFile)) {
    copyFileSync(synthFile, path.join(root, 'examples/orders/orders.synth'));
    const r = spawnSync(process.execPath, [synthCli, 'parse', synthFile, '--strict', '--pretty'], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) {
        console.error(`FAILED ${path.relative(skill, synthFile)}\n${r.stderr.trim()}`);
        failed++;
    } else {
        writeFileSync(path.join(root, 'examples/orders/orders.synth.json'), r.stdout);
        console.error(`orders.synth.json  ←  ${path.relative(skill, synthFile)}`);
    }
    const y = spawnSync(process.execPath, [synthCli, 'parse', synthFile, '--strict', '-f', 'yaml'], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (y.status !== 0) {
        console.error(`FAILED ${path.relative(skill, synthFile)} -f yaml\n${y.stderr.trim()}`);
        failed++;
    } else {
        // the modeline lets an editor with the YAML language server validate the file offline
        writeFileSync(path.join(root, 'examples/orders/orders.synth.yaml'), `# yaml-language-server: $schema=../../schema/synth-scenario.schema.json\n${y.stdout}`);
        console.error(`orders.synth.yaml  ←  ${path.relative(skill, synthFile)}`);
    }
} else {
    console.error(`skipped orders.synth: ${existsSync(synthCli) ? 'scenario' : 'specy-synth parser'} not found`);
}
// Other scenarios of the orders model, as .synth only ("give me a bad quarter", written by the
// synth-design skill; a real catalogue as a given, with the CSV it reads; conditional rules and
// grammars, with the grammar files they read).
for (const extra of ['bad-quarter.synth', 'catalogue.synth', 'catalogue.csv', 'rules.synth', 'vocab/product-names.json', 'vocab/blurbs.json', 'links.synth', 'vocab/failure-reasons.json']) {
    const from = path.join(skill, 'examples/ecommerce/v2', extra);
    if (existsSync(from)) {
        mkdirSync(path.dirname(path.join(root, 'examples/orders', extra)), { recursive: true });
        copyFileSync(from, path.join(root, 'examples/orders', extra));
        console.error(`${extra}  ←  ${path.relative(skill, from)}`);
    }
}
// rules.synth and links.synth also as JSON: the tests of the examples, and a checkout without the parser, read them
for (const name of ['rules', 'links']) {
    const file = path.join(skill, `examples/ecommerce/v2/${name}.synth`);
    if (!existsSync(synthCli) || !existsSync(file)) continue;
    const r = spawnSync(process.execPath, [synthCli, 'parse', file, '--strict', '--pretty'], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) {
        console.error(`FAILED ${path.relative(skill, file)}\n${r.stderr.trim()}`);
        failed++;
    } else {
        writeFileSync(path.join(root, `examples/orders/${name}.synth.json`), r.stdout);
        console.error(`${name}.synth.json  ←  ${path.relative(skill, file)}`);
    }
}
// teaching.synth lives here, not in metamodels (the example the object diagrams use: three orders,
// three states); its parsed copy is re-made from it so the two never drift.
const teachingFile = path.join(root, 'examples/orders/teaching.synth');
if (existsSync(synthCli)) {
    const r = spawnSync(process.execPath, [synthCli, 'parse', teachingFile, '--strict', '--pretty'], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) {
        console.error(`FAILED examples/orders/teaching.synth\n${r.stderr.trim()}`);
        failed++;
    } else {
        writeFileSync(`${teachingFile}.json`, r.stdout);
        console.error('teaching.synth.json  ←  examples/orders/teaching.synth');
    }
}
// The schema of the scenario document: metamodels owns it, synthy ships a copy (specy-synthy/schema).
const schemaFile = path.join(skill, 'src/schemas/synth-scenario.schema.json');
if (existsSync(schemaFile)) {
    mkdirSync(path.join(root, 'schema'), { recursive: true });
    copyFileSync(schemaFile, path.join(root, 'schema/synth-scenario.schema.json'));
    console.error(`schema/synth-scenario.schema.json  ←  ${path.relative(skill, schemaFile)}`);
} else {
    console.error(`FAILED: ${schemaFile} not found`);
    failed++;
}
process.exit(failed ? 1 : 0);
