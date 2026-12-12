'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, ApiError, type PublicUser, type SessionResponse } from './api';

type Status = 'loading' | 'signed-in' | 'signed-out';

interface SessionValue {
  status: Status;
  user: PublicUser | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, captchaToken?: string) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<PublicUser | null>(null);

  const accept = useCallback((data: SessionResponse) => {
    api.setCsrfToken(data.csrfToken);
    setUser(data.user);
    setStatus('signed-in');
  }, []);

  const signedOut = useCallback(() => {
    api.setCsrfToken(null);
    setUser(null);
    setStatus('signed-out');
  }, []);

  const reload = useCallback(async () => {
    try {
      accept(await api.get<SessionResponse>('/me'));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) signedOut();
      else throw err;
    }
  }, [accept, signedOut]);

  // On first load, ask the API who is signed in (the session cookie is not readable here).
  useEffect(() => {
    let cancelled = false;
    api.get<SessionResponse>('/me').then(
      (data) => {
        if (!cancelled) accept(data);
      },
      () => {
        if (!cancelled) signedOut();
      },
    );
    return () => {
      cancelled = true;
    };
  }, [accept, signedOut]);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      user,
      reload,
      login: async (email, password) => {
        accept(await api.post<SessionResponse>('/auth/login', { email, password }));
      },
      register: async (email, password, captchaToken) => {
        accept(
          await api.post<SessionResponse>('/auth/register', { email, password, captchaToken }),
        );
      },
      logout: async () => {
        try {
          await api.post('/auth/logout');
        } finally {
          signedOut();
        }
      },
    }),
    [status, user, reload, accept, signedOut],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
