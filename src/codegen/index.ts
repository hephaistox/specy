/**
 * `synthesis codegen`: generators of individuals emitted from the model, in a
 * project's own language. The spec is read off the plan (src/codegen/spec.ts);
 * each target renders it.
 */
import type { DomainModel } from '../domain/model.js';
import type { Scenario } from '../scenario/model.js';
import type { OutputFile } from '../emit/bundle.js';
import { buildSpec, type GeneratorSpec, type SpecOptions } from './spec.js';
import { emitFastCheck } from './fastcheck.js';

export const CODEGEN_TARGETS = ['fast-check'] as const;
export type CodegenTarget = (typeof CODEGEN_TARGETS)[number];

export interface CodegenOptions extends SpecOptions {
    to: CodegenTarget;
}

export interface CodegenResult {
    spec: GeneratorSpec;
    files: OutputFile[];
}

export function codegen(domain: DomainModel, scenario: Scenario | undefined, opts: CodegenOptions): CodegenResult {
    const spec = buildSpec(domain, scenario, opts);
    switch (opts.to) {
        case 'fast-check':
            return { spec, files: emitFastCheck(spec) };
    }
}

export { buildSpec } from './spec.js';
export type { GeneratorSpec, ElementSpec, FieldSpec, TypeSpec, Derivation, InvariantSpec } from './spec.js';
