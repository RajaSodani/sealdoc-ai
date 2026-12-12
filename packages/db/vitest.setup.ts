import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

/**
 * One in-memory MongoDB for the whole test run; each test file uses its own database.
 * A one-node replica set, like Atlas and docker-compose, so transactions and change streams work.
 */
export default async function setup(project: TestProject) {
  const server = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  project.provide('mongoUri', server.getUri());
  return async () => {
    await server.stop();
  };
}

// The ProvidedContext type for 'mongoUri' is declared in src/test-helpers.ts.
