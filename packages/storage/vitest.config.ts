import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: [fileURLToPath(import.meta.resolve('@sealdoc/db/vitest-setup'))],
    // Downloading the MongoDB binary on a cold cache can take a while.
    hookTimeout: 120_000,
  },
});
