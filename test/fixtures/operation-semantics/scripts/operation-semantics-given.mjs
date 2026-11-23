// The given state of a case of operation-semantics.conformance.json as a generation document, shared by the
// builder (which validates it against the contract) and the runner (which hands it to the interpreter).
import { createHash } from 'node:crypto';

export const SUITE_CLOCK = '2026-03-02T09:00:00Z';
export const SUITE_SEED = 7;

// the written stubs, by operation, and the operations a default stub answered before (`defaultStubs`, R11.7)
export const stubEntries = given => [
    ...(given.defaultStubs ?? []).map(operation => ({ operation, author: 'default' })),
    ...Object.entries(given.stubs ?? {}).map(([operation, s]) => ({ operation, file: s.file, sha256: createHash('sha256').update(s.source).digest('hex'), author: s.author })),
];

/** The case's given state wrapped in a minimal generation: name, kind story, model, recipe (no horizon). */
export function givenGeneration(c, fixtures, model = { id: c.model, digest: 'conformance' }) {
    const g = c.given ?? {};
    const stubs = stubEntries(g);
    const clock = g.clock ?? SUITE_CLOCK;
    return {
        $schema: 'https://specy.ai/schemas/generation/1.json',
        name: `conformance-${c.id}`.replace(/[^A-Za-z0-9._-]/g, '-'),
        kind: 'story',
        synthetic: true,
        createdAt: clock,
        model,
        recipe: { tool: 'operation-semantics-conformance', version: '1.0', seed: String(g.seed ?? SUITE_SEED), asOf: clock },
        individuals: structuredClone([...(g.fixture ? fixtures[g.fixture].individuals : []), ...(g.add ?? [])]),
        ...(g.warnings ? { warnings: structuredClone(g.warnings) } : {}),
        ...(g.log ? { log: structuredClone(g.log) } : {}),
        ...(g.patches ? { patches: structuredClone(g.patches) } : {}),
        ...(stubs.length ? { stubs } : {}),
        ...(g.run ? { run: structuredClone(g.run) } : {}),
    };
}
