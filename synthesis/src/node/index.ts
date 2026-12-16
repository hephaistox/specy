/**
 * specy-synthy/node: the file-level pipeline the CLI and the MCP server use,
 * for programs and test suites. Node only.
 *
 *   const { certificate } = await verifyDirectory('test/fixtures/synthy');   // a project's test run
 *   await exportFixtures('synthy-out', { to: 'dbt', dest: '.' });
 */
export { InputError, loadDomain, loadScenario, loadScenarioText, loadInputs, readOutputFolder, findParser, findSynthParser, parseDiagnostics } from './inputs.js';
export type { Inputs, InputOptions, OutputFolder, Diagnostic } from './inputs.js';
export { runGenerate, verifyDirectory, refreshTrace, scenarioRequirements, inferencesFile } from './run.js';
export type { GenerateOptions, GenerateRun, VerifyRun } from './run.js';
export { exportFixtures, ExportRefused, EXPORT_TARGETS, seedNames, dbtSql, dbtTest, tableEdn, questionsEdn } from './export.js';
export type { ExportOptions, ExportResult, ExportTarget } from './export.js';
export { readRequirements, readRequirementsFile } from './sysreq.js';
export { serveMcp, handle as handleMcpMessage, PROTOCOL_VERSIONS } from '../mcp/server.js';
export { fileStore, serveTwin, answer as answerTwin, loadTwinFiles, readTwinFile } from './twin.js';
export type { TwinFiles } from './twin.js';
