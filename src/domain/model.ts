/**
 * Types for the clean JSON that `specy-domain parse` emits
 * (specy-skill/src/langium/specy-domain/src/cli/domain-model.ts).
 *
 * Synthy consumes that JSON rather than re-parsing `.domain` text: the Specy app
 * already holds a parsed model in the browser, and the CLI can shell out to the
 * parser. Only the slots synthy reads are typed precisely; everything else stays
 * open so a newer parser never breaks the loader.
 */

export type Expr = Record<string, unknown> | string;
export type Clause = Record<string, unknown>;

export interface FieldModel {
    name: string;
    type: string;
    optional?: boolean;
    constraints?: string[];
    description?: string;
}

export interface ReferenceModel {
    name: string;
    target: string;
    cardinality?: string;
    description?: string;
}

export interface IdentityModel {
    name: string;
    type: string;
}

export interface InvariantModel {
    name: string;
    description?: string;
    params?: string[];
    expression: Expr;
    enforcement?: string;
    satisfies?: string[];
}

export interface StateModel {
    name: string;
    kind: 'state' | 'final' | string;
    description?: string;
    invariants?: InvariantModel[];
}

export interface TransitionModel {
    from: string;
    to: string;
    on: string;
    description?: string;
    conditions?: unknown[];
}

export interface StateMachineModel {
    name: string;
    description?: string;
    states?: StateModel[];
    transitions?: TransitionModel[];
}

export interface OperationModel {
    name: string;
    description?: string;
    on?: string;
    accepts?: string[];
    returns?: string;
    safety?: string;
    idempotent?: boolean;
    emits?: string[];
    detail?: Clause[];
    satisfies?: string[];
}

export interface EnumValueModel {
    name: string;
    value?: string | number | boolean;
    description?: string;
}

export interface ConstructModel {
    kind: string;
    name: string;
    description?: string;
    satisfies?: string[];
    metadata?: Record<string, unknown>;
    fields?: FieldModel[];
    identity?: IdentityModel;
    references?: ReferenceModel[];
    /** aggregate: non-root child entities */
    entities?: string[];
    operations?: OperationModel[];
    stateMachines?: StateMachineModel[];
    invariants?: InvariantModel[];
    /** enum */
    values?: EnumValueModel[];
    valueType?: string;
    /** read-only entity */
    sourcedFrom?: string;
    /** events */
    about?: string;
    causedBy?: string;
    from?: string;
    guard?: Expr;
    /** reaction */
    triggeredBy?: string[];
    effects?: string;
    /** module-level invariant */
    on?: string;
    must?: Expr;
    enforcement?: string;
    /** agreement */
    participants?: string[];
    predicate?: Expr;
    [key: string]: unknown;
}

export type DefinitionGroups = Record<string, ConstructModel[]>;

export interface ModuleModel {
    name: string;
    description?: string;
    dependencies?: string[];
    definitions?: DefinitionGroups;
}

export interface ContextModel {
    name: string;
    shortname?: string;
    description?: string;
    modules?: ModuleModel[];
    definitions?: DefinitionGroups;
}

export interface OrganizationModel {
    name: string;
    description?: string;
    contexts?: ContextModel[];
}

export interface DomainModel {
    /** Written by `specy-domain parse` since 1.1.0; synthy refuses older or unknown output (SYN-E021). */
    parser?: { name: string; version: string };
    organizations?: OrganizationModel[];
    contexts?: ContextModel[];
    modules?: ModuleModel[];
    definitions?: DefinitionGroups;
}
