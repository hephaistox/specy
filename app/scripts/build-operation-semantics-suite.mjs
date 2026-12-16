#!/usr/bin/env node
// The conformance suite of the operation semantics lives in synthesis: conformance/ beside docs/OPERATION_SEMANTICS.md.
// This runs build-operation-semantics-suite.mjs there, with the same arguments. Synthesis is ../synthesis, or $SYNTHESIS.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const synthesis = resolve(process.env.SYNTHESIS ?? join(dirname(fileURLToPath(import.meta.url)), '../../synthesis'));
await import(pathToFileURL(join(synthesis, 'conformance/build-operation-semantics-suite.mjs')).href);
