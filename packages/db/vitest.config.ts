import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./vitest.setup.ts'],
    // Downloading the MongoDB binary on a cold cache can take a while.
    hookTimeout: 120_000,
  },
});
