/**
 * specy-synthy — spec-conformant synthetic data for Specy `.domain` models.
 *
 *   const dataset = generate(domainJson, scenario);      // pure, browser-safe
 *   const cert = await certify(dataset, await createNodeEngine());
 *
 * Browser: import { createBrowserEngine } from 'specy-synthy/verify/browser'.
 */
export { VERSION } from './version.js';
export type * from './domain/model.js';
export { DomainIndex, parseCardinality } from './domain/index.js';
export { parserCompatibility, compareVersions, MIN_PARSER_VERSION, PARSER_NAME } from './domain/parser-version.js';
export type { ParserCompatibility } from './domain/parser-version.js';
export { parseExpr, render as renderExpr } from './domain/expr.js';
export type { Node as ExprNode } from './domain/expr.js';
export type * from './scenario/model.js';
export { parseScenario, parseDuration, instantMs, scenarioSchemaMajor, ScenarioFormatError, SCENARIO_FORMAT_CODE, SCENARIO_SCHEMA_ID, SCENARIO_SCHEMA_MAJOR } from './scenario/load.js';
export { readScenario, readDocument, writeScenario, canonicalScenario, detectFormat, formatOfFile, scenarioExtension, toYaml, SCENARIO_FORMATS } from './scenario/format.js';
export type { ScenarioFormat, ReadOptions, WriteOptions } from './scenario/format.js';
export { printScenario } from './scenario/print.js';
export { parsePredicate, renderPredicate, PredicateError } from './scenario/predicate.js';
export type { Predicate } from './scenario/predicate.js';
export type { PrintOptions } from './scenario/print.js';
export { check, assertFeasible, summarize } from './check/index.js';
export type { CheckReport } from './check/index.js';
export { InfeasibleScenario, formatConflict } from './check/conflicts.js';
export { CODES, codeInfo, explain, formatExplanation } from './check/codes.js';
export type { CodeInfo, Explanation } from './check/codes.js';
export type { Conflict } from './check/conflicts.js';
export { buildPlan } from './engine/plan.js';
export type { Plan, EntityPlan } from './engine/plan.js';
export { generate, GenerationInfeasible } from './engine/generate.js';
export type { GenerateOptions } from './engine/generate.js';
export { exactSplit, largestRemainder, fitWithinBounds, assignCategories, assignWithin } from './engine/apportion.js';
export type { Coupling, WalkSpec } from './engine/coupling.js';
export type { Causality, ReactionInfo } from './engine/causality.js';
export { REJECTION_COLUMNS, DEFAULT_REJECTIONS } from './engine/rejections.js';
export { DEFAULT_LATENCY_SECONDS } from './engine/causality.js';
export { periodKey, periodRange, periodsBetween, sqlPeriodExpr } from './engine/periods.js';
export { Anchor } from './rng/anchor.js';
export { Stream } from './rng/stream.js';
export { hash128, digest } from './rng/hash.js';
export type { Fact, Tier } from './engine/facts.js';
export type { Dataset, Table, Column, ColumnType, Manifest, ManifestColumn, PlanSummary, TableFormat, StoredFormat } from './emit/dataset.js';
export { tableFile, tableFiles } from './emit/dataset.js';
export { toCsv, parseCsv, formatCell, coerceCell } from './emit/csv.js';
export { toJson, toJsonRows, fromJsonRows, jsonCell } from './emit/json.js';
export { toObject, toObjects, individual } from './emit/objects.js';
export type { Individual, IndividualOptions, Stub, HistoryEntry } from './emit/objects.js';
export { toGeneration, mergeView, modelDigest, generationName, instantText, allIndividuals, findIndividuals, historyOf, checksOf, GENERATION_SCHEMA_ID } from './emit/generation.js';
export { evaluateChecks, evaluateNextPreconditions, evaluateStepPreconditions } from './rules/checks.js';
/**
 * The interpreter of docs/OPERATION_SEMANTICS.md 1.0, generation in, generation out: `applyCommand`, `next`,
 * `runUntilQuiet`, `runUntil`, `runUntilNothingDue`, `inject`, `applyEdit`, `undo`, `fork`, `replay`,
 * `checkProbes`, `evaluate`, `agenda`, `offers`, `readView`, and the executability report (`report`, §10).
 */
export * as interpreter from './interpreter/index.js';
/**
 * The twin (ROADMAP, M14): a model served as its API. `twin.createTwin(model, { twin, openapi })` answers the routes
 * of an OpenAPI description through `fetch(request)`; `specy-synthy/twin` is the same module on its own.
 */
export * as twin from './twin/index.js';
// the stripper of stub sources both hosts use (Node's and the browser's Web Worker): erasable TypeScript only
export { stripTypes } from './interpreter/strip.js';
export { executabilityReport } from './interpreter/report.js';
export type { ReportEntry, ReportClass } from './interpreter/report.js';
export type { AgendaItem } from './interpreter/agenda.js';
export type { StubHost, StubOutcome, StubCallContext } from './interpreter/stubs.js';
export { describeSlots, describePath, fits, parseSlotPath, elementOf, ownedCollectionName, childCollections, acceptsOf } from './edits/slots.js';
export type { SlotDescription, SlotKind, SlotEdit, PathSegment } from './edits/slots.js';
export { applyPatch, applyToIndividuals, readPath, clockOf } from './edits/apply.js';
export type { Patch, ApplyResult, ApplyOptions, Dangling } from './edits/apply.js';
export { undoStep, undoLastPatch, removePatch } from './edits/undo.js';
export type { UndoResult } from './edits/undo.js';
export { produceAgain, toRecipeForm, canProduceAgain, inferencesOf } from './edits/replay.js';
/**
 * Inferred fields (ROADMAP, M15): `enrich(dataset, { inferrer, policy, lock })` replaces the text fields a scenario
 * declares `infer` by what a language model writes from each row's values, or by what the lock recorded.
 */
export { enrich, enrichPinned, inferenceEstimate, inferenceCells, askInferences, InferenceLock, inferenceKey } from './infer/index.js';
export type { EnrichOptions, EnrichResult, FieldInferences, InferencePolicy, InferenceReport, InferenceRequest, Inferrer, LockEntry, InferPlan } from './infer/index.js';
export { duplicatePatch } from './edits/duplicate.js';
export { proposeIndividual } from './edits/propose.js';
export { timeline, Timeline, describeStep, markOf } from './edits/timeline.js';
export type { TimelineOptions, StepDescription } from './edits/timeline.js';
export { sameValue, namesInstance, InstanceLookup } from './emit/instances.js';
export type { ProposeOptions, ProposeResult } from './edits/propose.js';
export type { DuplicateOptions } from './edits/duplicate.js';
export type { ProduceOptions, ProduceResult } from './edits/replay.js';
export type { EvaluateOptions, EvaluatedChecks, UnreadableRule, CheckSource } from './rules/checks.js';
export type { Generation, GenerationOptions, GenerationIndividual, GenerationRef, GenerationStep, GenerationChange, GenerationEvent, GenerationCheck, GenerationSameValue, FoundIndividual } from './emit/generation.js';
export { questionsFromFacts } from './verify/questions.js';
export type { Question, Ask } from './verify/questions.js';
export { certify } from './verify/certificate.js';
export type { Certificate, QuestionResult } from './verify/certificate.js';
export type { SqlEngine } from './verify/sql-engine.js';
export { csvLoadPlan } from './verify/sql-engine.js';
export { traceability, formatTrace, tablesRead } from './verify/trace.js';
export type { TraceMap, TraceEntry, TraceStatus, Requirement } from './verify/trace.js';
export { loadSql, loadStatement, loadStatements } from './emit/loadsql.js';
export { sha256, Sha256 } from './emit/sha256.js';
export { OUTPUT_FORMAT_MAJOR, MANIFEST_SCHEMA_ID, QUESTIONS_SCHEMA_ID, CERTIFICATE_SCHEMA_ID, dataDigests } from './emit/formats.js';
export type { InputFile, FileDigests, Hasher } from './emit/formats.js';
export { postgresSql } from './emit/postgres.js';
export { describeData, reportMarkdown } from './verify/report.js';
export type { DataReport, TableReport, ColumnReport } from './verify/report.js';
export { certificateDocument } from './verify/certificate.js';
export { FACT_KINDS } from './engine/facts.js';
export { codegen, buildSpec, CODEGEN_TARGETS } from './codegen/index.js';
export type { CodegenTarget, CodegenOptions, CodegenResult, GeneratorSpec, ElementSpec, FieldSpec, TypeSpec, Derivation, InvariantSpec } from './codegen/index.js';
