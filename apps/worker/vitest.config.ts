import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // One in-memory MongoDB replica set for the run (shared with packages/db).
    globalSetup: [fileURLToPath(import.meta.resolve('@sealdoc/db/vitest-setup'))],
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
