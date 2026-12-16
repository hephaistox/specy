/**
 * `specy-synthy/twin`: a model served as its API (ROADMAP, M14). `createTwin(model, { twin, openapi })` seeds a world
 * once and answers the routes of an OpenAPI description through `fetch(request)`: a route bound to a command applies
 * it, a route bound to a read or a list reads the state the commands left, a refusal is the model's own.
 */
export { createTwin, emptyWorld, seededWorld, refTo } from './twin.js';
export type { Twin, TwinOptions, TwinSession, TwinState, TwinStore, CommandResult } from './twin.js';
export { parseTwin, TwinFormatError, TWIN_SCHEMA_ID, DEFAULT_STATUS, DEFAULT_ERROR_BODY, isCommandBinding, isUnbound, isView } from './document.js';
export type { TwinDocument, TwinBinding, TwinCommandBinding, TwinView, TwinUnbound, TwinResource, TwinMember, TwinSource, TwinErrors, TwinRefusal } from './document.js';
export { readOpenApi, matchRoute, basePathOf, successStatus } from './openapi.js';
export type { Api, ApiOperation, ApiParameter, JsonSchema, RouteMatch } from './openapi.js';
export { Wire, upperSnake } from './wire.js';
export { checkTwin, summarizeTwin, TWIN_CODES } from './check.js';
export type { TwinFinding, TwinCodeInfo } from './check.js';
export { bindTwin, wordsOf } from './bind.js';
export type { BindOptions } from './bind.js';
