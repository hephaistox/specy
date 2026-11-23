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
 *   test/fixtures/bakery/bakery-story.synth (+ .json) the conformance story with pins and copies, and its model
 *                                              (test/fixtures/domains/bakery.domain.json, with the other examples)
 *   schema/synth-scenario.schema.json          the scenario document's JSON Schema, owned by metamodels
 *   schema/generation.schema.json              the generation document's JSON Schema (synthesis generation), owned by metamodels
 *   test/fixtures/operation-semantics/         the conformance suite of OPERATION_SEMANTICS.md, owned by the app
 *                                              ($SPECY_APP, or ../app): the suite, every model of it also in parsed
 *                                              form (so that CI needs no parser), its two models, its runner, and
 *                                              metamodels' exporter of acceptance tests bundled in one file
 *                                              (metamodels/…/formats/acceptance/export.js, $SPECY_METAMODELS for it)
 *   test/fixtures/metamodels/generation-document.js  metamodels' validator of a generation, bundled in one file
 *
 * Uses the specy-domain parser CLI ($SPECY_DOMAIN_CLI, or the sibling metamodels
 * checkout, $SPECY_METAMODELS). Re-run after changing the parser or an example.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
// The conformance story with pins and copies (metamodels/examples/conformance): its .synth, the model next to it so
// `domain-source` resolves, and the JSON specy-synth parses it to (a checkout without the parser reads that)
{
    const dir = path.join(root, 'test/fixtures/bakery');
    const story = path.join(skill, 'examples/conformance/bakery-story.synth');
    const model = path.join(skill, 'examples/conformance/bakery.domain');
    if (existsSync(story) && existsSync(model)) {
        mkdirSync(dir, { recursive: true });
        copyFileSync(story, path.join(dir, 'bakery-story.synth'));
        copyFileSync(model, path.join(dir, 'bakery.domain'));
        console.error('bakery-story.synth, bakery.domain  ←  examples/conformance');
        if (existsSync(synthCli)) {
            const r = spawnSync(process.execPath, [synthCli, 'parse', story, '--strict', '--pretty'], { encoding: 'utf8', maxBuffer: 1 << 28 });
            if (r.status !== 0) {
                console.error(`FAILED examples/conformance/bakery-story.synth\n${r.stderr.trim()}`);
                failed++;
            } else {
                writeFileSync(path.join(dir, 'bakery-story.synth.json'), r.stdout);
                console.error('bakery-story.synth.json  ←  examples/conformance/bakery-story.synth');
            }
        }
    } else {
        console.error('skipped the bakery story: examples/conformance/bakery-story.synth not found');
    }
}
// The schemas of the scenario document and of the generation document synthy writes (synthesis generation):
// metamodels owns them, synthy ships a copy (specy-synthy/schema, specy-synthy/schema/generation.schema.json).
for (const name of ['synth-scenario.schema.json', 'generation.schema.json']) {
    const schemaFile = path.join(skill, 'src/schemas', name);
    if (existsSync(schemaFile)) {
        mkdirSync(path.join(root, 'schema'), { recursive: true });
        copyFileSync(schemaFile, path.join(root, 'schema', name));
        console.error(`schema/${name}  ←  ${path.relative(skill, schemaFile)}`);
    } else {
        console.error(`FAILED: ${schemaFile} not found`);
        failed++;
    }
}
// The conformance suite of the interpreter (OPERATION_SEMANTICS.md §13): the app owns it; synthy runs a copy in CI.
// Each model gets its parsed form inline (`parsed`), which the runner reads before it would call the parser.
{
    const app = process.env.SPECY_APP ?? path.resolve(root, '../app');
    const suiteFile = path.join(app, 'operation-semantics.conformance.json');
    const dir = path.join(root, 'test/fixtures/operation-semantics');
    if (existsSync(suiteFile)) {
        mkdirSync(path.join(dir, 'scripts'), { recursive: true });
        const suite = JSON.parse(readFileSync(suiteFile, 'utf8'));
        const work = mkdtempSync(path.join(tmpdir(), 'opsem-sync-'));
        for (const [name, m] of Object.entries(suite.models ?? {})) {
            if (m.parsed) continue;
            const file = m.file ? path.join(app, m.file) : path.join(work, `${name}.domain`);
            if (!m.file) writeFileSync(file, m.dsl);
            else copyFileSync(file, path.join(dir, path.basename(m.file)));
            const r = spawnSync(process.execPath, [cli, 'parse', file], { encoding: 'utf8', maxBuffer: 1 << 28 });
            if (r.status !== 0) {
                console.error(`FAILED operation-semantics model ${name}\n${r.stderr.trim()}`);
                failed++;
                continue;
            }
            m.parsed = JSON.parse(r.stdout);
        }
        writeFileSync(path.join(dir, 'operation-semantics.conformance.json'), JSON.stringify(suite, null, 1) + '\n');
        for (const f of ['run-operation-semantics-suite.mjs', 'operation-semantics-given.mjs']) copyFileSync(path.join(app, 'scripts', f), path.join(dir, 'scripts', f));
        console.error(`operation-semantics/ (${(suite.cases ?? []).length} cases, ${Object.keys(suite.models ?? {}).length} models)  ←  ${path.relative(root, app)}`);
        // the exporter of acceptance tests the runner's export cases call (metamodels' acceptanceTests), in one file
        // where the runner looks for it under $SPECY_METAMODELS, yaml and ajv left to this package's own
        const exporter = path.join(skill, 'src/langium/specy-domain/out/formats/acceptance/export.js');
        const into = path.join(dir, 'metamodels/src/langium/specy-domain/out/formats/acceptance/export.js');
        if (existsSync(exporter)) {
            const { buildSync } = await import('esbuild');
            mkdirSync(path.dirname(into), { recursive: true });
            buildSync({ entryPoints: [exporter], bundle: true, format: 'esm', platform: 'node', outfile: into, legalComments: 'none', external: ['yaml', 'ajv', 'ajv/*'], banner: { js: '// synced by scripts/sync-fixtures.mjs from metamodels (src/formats/acceptance/export.ts): do not edit' } });
            console.error(`operation-semantics/metamodels/…/acceptance/export.js  ←  ${path.relative(skill, exporter)}`);
        } else {
            console.error(`FAILED: ${exporter} not found (build metamodels' parser)`);
            failed++;
        }
        // metamodels' validator of a generation (schema and document rules, GEN-*), in one file: every example's
        // generation passes it, as `specy instances` and `specy run` require (test/reexecute.test.ts)
        const validator = path.join(skill, 'src/langium/specy-domain/out/formats/generation/document.js');
        const validatorInto = path.join(root, 'test/fixtures/metamodels/generation-document.js');
        if (existsSync(validator)) {
            const { buildSync } = await import('esbuild');
            mkdirSync(path.dirname(validatorInto), { recursive: true });
            buildSync({ stdin: { contents: `export { validateGeneration } from ${JSON.stringify(validator)};`, resolveDir: root, loader: 'js' }, bundle: true, format: 'esm', platform: 'node', outfile: validatorInto, legalComments: 'none', external: ['yaml', 'ajv', 'ajv/*'], banner: { js: '// synced by scripts/sync-fixtures.mjs from metamodels (src/formats/generation/document.ts): do not edit' } });
            console.error(`metamodels/generation-document.js  ←  ${path.relative(skill, validator)}`);
        } else {
            console.error(`FAILED: ${validator} not found (build metamodels' parser)`);
            failed++;
        }
    } else {
        console.error(`skipped the conformance suite: ${suiteFile} not found`);
    }
}
process.exit(failed ? 1 : 0);
