# Operation semantics: moved

The operation semantics and its conformance suite live in synthesis, which publishes them with the interpreter:

- the document: `../synthesis/docs/OPERATION_SEMANTICS.md`;
- the suite, its builder, its runner and its models: `../synthesis/conformance/`.

`scripts/run-operation-semantics-suite.mjs`, `scripts/build-operation-semantics-suite.mjs` and
`scripts/operation-semantics-given.mjs` here run or re-export those of `../synthesis/conformance/`.
