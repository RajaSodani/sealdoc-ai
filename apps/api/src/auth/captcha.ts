import type { ServerEnv } from '@sealdoc/shared';

/**
 * CAPTCHA hook for registration. Off by default; set CAPTCHA_PROVIDER=turnstile and
 * TURNSTILE_SECRET_KEY to require a Cloudflare Turnstile token. Another provider only needs
 * a new implementation of this interface.
 */
export interface CaptchaVerifier {
  readonly enabled: boolean;
  verify(token: string | undefined, ip: string | undefined): Promise<boolean>;
}

export const noCaptcha: CaptchaVerifier = {
  enabled: false,
  verify: () => Promise.resolve(true),
};

export class TurnstileVerifier implements CaptchaVerifier {
  readonly enabled = true;

  constructor(
    private readonly secret: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async verify(token: string | undefined, ip: string | undefined): Promise<boolean> {
    if (!token) return false;
    const body = new URLSearchParams({ secret: this.secret, response: token });
    if (ip) body.set('remoteip', ip);
    try {
      const res = await this.fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(5000),
      });
      const data = (await res.json()) as { success?: boolean };
      return data.success === true;
    } catch {
      return false;
    }
  }
}

export function captchaFromEnv(env: ServerEnv): CaptchaVerifier {
  if (env.CAPTCHA_PROVIDER === 'turnstile' && env.TURNSTILE_SECRET_KEY) {
    return new TurnstileVerifier(env.TURNSTILE_SECRET_KEY);
  }
  return noCaptcha;
}
