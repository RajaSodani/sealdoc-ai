import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@sealdoc/shared'],
  // A self-contained server for the container image. In this monorepo the build runs in
  // apps/web, so trace files from the repository root to include the workspace packages.
  output: 'standalone',
  outputFileTracingRoot: path.resolve(process.cwd(), '../..'),
};

export default nextConfig;
