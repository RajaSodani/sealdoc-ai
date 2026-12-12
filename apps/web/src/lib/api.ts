/**
 * Browser client for the SealdocAI API.
 * - Sends cookies (the session lives in httpOnly cookies the page cannot read).
 * - Adds the CSRF token to every state-changing call.
 * - On an expired session, refreshes once (one refresh at a time) and retries.
 */

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export interface PublicUser {
  id: string;
  email: string;
  role: 'user' | 'admin';
  credits: { balance: number; reserved: number };
  preferences: { defaultModel: string };
  createdAt: string;
}

export interface SessionResponse {
  user: PublicUser;
  csrfToken: string;
}

type FetchFn = typeof fetch;

export class ApiClient {
  private csrfToken: string | null = null;
  private refreshing: Promise<boolean> | null = null;

  constructor(
    private readonly baseUrl: string = API_URL,
    private readonly fetchFn: FetchFn = (...args) => fetch(...args),
  ) {}

  setCsrfToken(token: string | null): void {
    this.csrfToken = token;
  }

  private async send(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken;
    return this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers,
      credentials: 'include',
      body: body === undefined ? null : JSON.stringify(body),
    });
  }

  /** One refresh at a time: parallel 401s share it, so the refresh token is never reused. */
  private refresh(): Promise<boolean> {
    this.refreshing ??= (async () => {
      try {
        const res = await this.send('POST', '/auth/refresh');
        if (!res.ok) return false;
        const data = (await res.json()) as SessionResponse;
        this.csrfToken = data.csrfToken;
        return true;
      } catch {
        return false;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res = await this.send(method, path, body);
    const isAuthRoute = path.startsWith('/auth/');
    if (res.status === 401 && !isAuthRoute && (await this.refresh())) {
      res = await this.send(method, path, body);
    }
    if (res.status === 204) return undefined as T;
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new ApiError(res.status, String(data.error ?? 'request_failed'), data);
    return data as T;
  }

  get<T>(path: string) {
    return this.request<T>('GET', path);
  }

  post<T>(path: string, body?: unknown) {
    return this.request<T>('POST', path, body);
  }
}

export const api = new ApiClient();

/** Plain-language messages for the API's error codes. */
export function errorMessage(err: unknown): string {
  if (!(err instanceof ApiError))
    return 'Could not reach SealdocAI. Check your connection and try again.';
  switch (err.code) {
    case 'invalid_credentials':
      return 'That email and password do not match.';
    case 'account_locked': {
      const minutes = Math.max(1, Math.ceil(Number(err.body.retryAfterSeconds ?? 900) / 60));
      return `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
    }
    case 'account_suspended':
      return 'This account is suspended. Contact your administrator.';
    case 'email_taken':
      return 'An account with this email already exists. Sign in instead.';
    case 'invalid_request':
      return 'Please check the highlighted fields.';
    case 'captcha_failed':
      return 'Please complete the check and try again.';
    case 'rate_limited':
      return 'Too many attempts from this network. Please wait a few minutes.';
    case 'invalid_reset_token':
      return 'This reset link has expired or was already used. Ask your administrator for a new one.';
    default:
      return 'Something went wrong. Please try again.';
  }
}
