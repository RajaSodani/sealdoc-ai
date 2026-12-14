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

  patch<T>(path: string, body?: unknown) {
    return this.request<T>('PATCH', path, body);
  }

  delete<T>(path: string) {
    return this.request<T>('DELETE', path);
  }

  /** A raw call for bodies that are not JSON (upload parts) or responses read as text. */
  async raw(
    method: string,
    path: string,
    init: { body?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const go = () =>
      this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        credentials: 'include',
        headers: {
          ...init.headers,
          ...(method !== 'GET' && this.csrfToken ? { 'X-CSRF-Token': this.csrfToken } : {}),
        },
        body: init.body ?? null,
        signal: init.signal ?? null,
      });
    let res = await go();
    if (res.status === 401 && (await this.refresh())) res = await go();
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new ApiError(res.status, String(data.error ?? 'request_failed'), data);
    }
    return res;
  }

  /**
   * POSTs JSON and reads the server-sent events the API streams back (chat answers).
   * Errors before the stream starts are thrown as ApiError, like any other call.
   */
  async stream(
    path: string,
    body: unknown,
    onEvent: (event: string, data: Record<string, unknown>) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await this.raw('POST', path, {
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      ...(signal ? { signal } : {}),
    });
    const reader = res.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (event && data) onEvent(event, JSON.parse(data) as Record<string, unknown>);
      }
    }
  }
}

export const api = new ApiClient();

/**
 * Why an answer failed, in plain words. Users cannot fix setup problems themselves, so
 * those point to the administrator (the server log has the provider's exact reason).
 */
export function aiErrorMessage(code: string): string {
  switch (code) {
    case 'ai_not_configured':
      return 'The AI service is not set up correctly (its API key was refused). Ask your administrator to check it.';
    case 'ai_model_not_found':
      return 'The AI model set by your administrator is not available on the AI account. Ask your administrator to check the model settings.';
    case 'ai_quota':
      return 'The AI account has run out of quota or billing credit. Ask your administrator to top it up.';
    case 'ai_busy':
      return 'The AI service is busy right now. Wait a moment and try again.';
    default:
      return 'The AI could not answer this time. Try again in a moment.';
  }
}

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
    case 'admin_protected':
      return 'Admin accounts cannot be suspended, demoted or sent a reset link.';
    case 'email_taken':
      return 'An account with this email already exists. Sign in instead.';
    case 'invalid_request':
      return 'Please check the highlighted fields.';
    case 'captcha_failed':
      return 'Please complete the check and try again.';
    case 'rate_limited':
      return 'Too many attempts from this network. Please wait a few minutes.';
    case 'insufficient_credits':
      return `You have run out of credits (${String(err.body.available ?? 0)} left). Ask your administrator for a top-up.`;
    case 'too_large':
      return 'That file is over the 100 MB limit.';
    case 'unsupported_format':
      return 'That file type is not supported. Use PDF, DOCX, XLSX, PPTX, TXT, MD or CSV.';
    case 'too_many_uploads':
      return 'Three uploads are already in progress. Wait for one to finish.';
    case 'content_mismatch':
      return 'The file does not match its extension.';
    case 'scope_too_large':
      return 'A chat can cover at most 25 documents. Pick fewer files or a smaller folder.';
    case 'no_ready_documents':
      return 'None of the documents in this chat are ready yet.';
    case 'model_unavailable':
      return 'The AI is not available right now. Ask your administrator to check the model settings.';
    case 'ai_not_configured':
    case 'ai_model_not_found':
    case 'ai_quota':
    case 'ai_busy':
      return aiErrorMessage(err.code);
    case 'provider_not_configured':
      return "The server has no API key for this model's provider, so it cannot be used yet.";
    case 'proposal_stale':
      return 'The document changed since this suggestion was made, so it can no longer be applied.';
    case 'folder_not_empty':
      return 'Move or delete what is in this folder first.';
    case 'name_taken':
      return 'That name is already used here.';
    case 'document_changed':
      return 'This document changed since you started (another tab or an accepted AI edit). Copy your changes, reload, and edit the newest version.';
    case 'no_changes':
      return 'Nothing changed, so there is nothing to save.';
    case 'empty_document':
      return 'The document cannot be empty.';
    case 'edit_too_large':
      return 'The text is too large to edit in the browser (5 MB at most).';
    case 'invalid_text':
      return 'The text has characters that cannot be saved. Remove them and try again.';
    case 'not_ready':
      return 'This document is still being processed. Try again in a moment.';
    case 'new_version_in_progress':
      return 'A newer file for this document is already being processed. Wait for it to finish.';
    case 'already_current':
      return 'That version is already the current one.';
    case 'default_must_stay_enabled':
      return 'The default model must stay enabled. Make another model the default first.';
    case 'enable_first':
      return 'Enable this model before making it the default.';
    case 'invalid_reset_token':
      return 'This reset link has expired or was already used. Ask your administrator for a new one.';
    default:
      return 'Something went wrong. Please try again.';
  }
}
