import { defineConfig } from 'tsup';

export default defineConfig({
  // The extraction thread is its own file: the sandbox starts it in a worker thread.
  entry: { index: 'src/index.ts', 'extract-thread': 'src/extract/thread.ts' },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  sourcemap: true,
  // Workspace packages ship TypeScript source, so bundle them; npm dependencies stay external.
  noExternal: [/^@sealdoc\//],
});
