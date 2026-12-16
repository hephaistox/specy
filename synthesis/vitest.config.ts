import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // the generators test/codegen.test.ts emits carry a property test of their own; it runs them in a project of theirs, not here
    exclude: ['**/node_modules/**', 'test/.codegen/**'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
