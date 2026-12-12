import type { ErrorRequestHandler, RequestHandler } from 'express';
import { createLogger, type Logger } from '@sealdoc/shared';
import { ZodError, type z } from 'zod';

/** An error with a status and a stable machine-readable code for the web app. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
    this.name = 'HttpError';
  }
}

/** Parses request input; failures become 400 with the offending field paths, never their values. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw result.error;
  return result.data;
}

export const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'not_found' });
};

const fallbackLog = createLogger('api', 'error');

/**
 * What gets logged about an unexpected error. Always the type and, for MongoDB, its error
 * code name. The message and stack only when `detailed` (development): in production a
 * driver message can quote stored values.
 */
export function describeError(err: unknown, detailed: boolean): Record<string, unknown> {
  if (!(err instanceof Error)) return { type: typeof err };
  const mongo = err as Error & { code?: unknown; codeName?: unknown };
  return {
    type: err.name,
    code: typeof mongo.code === 'number' || typeof mongo.code === 'string' ? mongo.code : undefined,
    codeName: typeof mongo.codeName === 'string' ? mongo.codeName : undefined,
    at: err.stack?.split('\n')[1]?.trim(),
    ...(detailed ? { detail: err.message, stack: err.stack } : {}),
  };
}

export function errorHandler(log: Logger = fallbackLog, detailed = false): ErrorRequestHandler {
  return (err: unknown, req, res, _next) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.code, ...err.details });
      return;
    }
    if (err instanceof ZodError) {
      const fields = [...new Set(err.issues.map((i) => i.path.join('.') || '(body)'))];
      res.status(400).json({ error: 'invalid_request', fields });
      return;
    }
    const status = (err as { status?: number }).status;
    if (status === 413) {
      res.status(413).json({ error: 'too_large' });
      return;
    }
    if (status === 400) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    log.error('unhandled error', {
      ...describeError(err, detailed),
      method: req.method,
      route: `${req.baseUrl}${req.route?.path ?? ''}`,
    });
    res.status(500).json({ error: 'internal' });
  };
}

/** One log line per request: method, path without query string, status and duration. */
export function requestLog(log: Logger): RequestHandler {
  return (req, res, next) => {
    const start = performance.now();
    res.on('finish', () => {
      if (req.path === '/health' || req.path === '/ready') return;
      log.info('request', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Math.round(performance.now() - start),
      });
    });
    next();
  };
}
