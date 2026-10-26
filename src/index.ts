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
export { parseScenario, parseDuration, ScenarioFormatError } from './scenario/load.js';
export { check, assertFeasible, summarize } from './check/index.js';
export type { CheckReport } from './check/index.js';
export { InfeasibleScenario, formatConflict } from './check/conflicts.js';
export type { Conflict } from './check/conflicts.js';
export { buildPlan } from './engine/plan.js';
export type { Plan, EntityPlan } from './engine/plan.js';
export { generate, GenerationInfeasible } from './engine/generate.js';
export type { GenerateOptions } from './engine/generate.js';
export { exactSplit, largestRemainder, fitWithinBounds, assignCategories } from './engine/apportion.js';
export { periodKey, periodRange, periodsBetween, sqlPeriodExpr } from './engine/periods.js';
export { Anchor } from './rng/anchor.js';
export { Stream } from './rng/stream.js';
export { hash128, digest } from './rng/hash.js';
export type { Fact, Tier } from './engine/facts.js';
export type { Dataset, Table, Column, ColumnType, Manifest, PlanSummary, TableFormat } from './emit/dataset.js';
export { toCsv, parseCsv, formatCell, coerceCell } from './emit/csv.js';
export { toJson, toJsonRows, fromJsonRows, jsonCell } from './emit/json.js';
export { questionsFromFacts } from './verify/questions.js';
export type { Question } from './verify/questions.js';
export { certify } from './verify/certificate.js';
export type { Certificate, QuestionResult } from './verify/certificate.js';
export type { SqlEngine } from './verify/sql-engine.js';
export { csvLoadPlan } from './verify/sql-engine.js';
