import { z } from 'zod';

export const serviceNameSchema = z.enum(['api', 'worker']);
export type ServiceName = z.infer<typeof serviceNameSchema>;

/** Body returned by every service's GET /health. */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: serviceNameSchema,
  version: z.string(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export function healthResponse(service: ServiceName, version: string): HealthResponse {
  return { status: 'ok', service, version };
}
