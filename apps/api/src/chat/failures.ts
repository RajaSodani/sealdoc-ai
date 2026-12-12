import { ProviderError } from '@sealdoc/ai';

/**
 * Why an AI call failed, as a code the web app explains to the user, plus what is safe
 * to log: provider, HTTP status and the provider's short error code. Never a message.
 */
export function aiFailure(err: unknown): { code: string; log: Record<string, unknown> } {
  if (!(err instanceof ProviderError)) {
    return { code: 'model_failed', log: { type: err instanceof Error ? err.name : typeof err } };
  }
  const log = {
    type: err.name,
    provider: err.provider,
    status: err.status,
    providerCode: err.code,
  };
  const code =
    err.status === 401 || err.status === 403
      ? 'ai_not_configured'
      : err.status === 404 || err.code === 'model_not_found' || err.code === 'not_found_error'
        ? 'ai_model_not_found'
        : err.code === 'insufficient_quota' || err.code === 'billing_hard_limit_reached'
          ? 'ai_quota'
          : err.status === 429 || err.status >= 500
            ? 'ai_busy'
            : 'model_failed';
  return { code, log };
}
