'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { hasAllPermissions, hasAnyPermission, type Permission } from '@670pass/shared';
import { api, loginRequest, logoutRequest, refreshSession, setUnauthenticatedHandler } from './api';
import type { UserDto } from './types';

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: Status;
  user: UserDto | null;
  login: (input: { username: string; password: string; totpCode?: string }) => Promise<UserDto>;
  logout: () => Promise<void>;
  reloadUser: () => Promise<UserDto | null>;
  setUser: (user: UserDto) => void;
  can: (permission: Permission) => boolean;
  canAny: (...permissions: Permission[]) => boolean;
  canAll: (...permissions: Permission[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [user, setUserState] = useState<UserDto | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const bootstrapped = useRef(false);

  const clear = useCallback(() => {
    setUserState(null);
    setStatus('anonymous');
    queryClient.clear();
  }, [queryClient]);

  // Silent session restore from the HttpOnly refresh cookie (React StrictMode runs effects twice in dev;
  // the single-flight refresh makes that harmless).
  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    void refreshSession().then((result) => {
      if (result) {
        setUserState(result.user);
        setStatus('authenticated');
      } else {
        setStatus('anonymous');
      }
    });
  }, []);

  useEffect(() => {
    setUnauthenticatedHandler(() => {
      clear();
      router.replace('/login');
    });
    return () => setUnauthenticatedHandler(null);
  }, [clear, router]);

  const login = useCallback<AuthContextValue['login']>(
    async (input) => {
      const result = await loginRequest(input);
      queryClient.clear();
      setUserState(result.user);
      setStatus('authenticated');
      return result.user;
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } finally {
      clear();
      router.replace('/login');
    }
  }, [clear, router]);

  const reloadUser = useCallback(async () => {
    try {
      const me = await api.get<UserDto>('/auth/me');
      setUserState(me);
      return me;
    } catch {
      return null;
    }
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const permissions = user?.permissions ?? [];
    return {
      status,
      user,
      login,
      logout,
      reloadUser,
      setUser: setUserState,
      can: (permission) => permissions.includes(permission),
      canAny: (...required) => hasAnyPermission(permissions, required),
      canAll: (...required) => hasAllPermissions(permissions, required),
    };
  }, [status, user, login, logout, reloadUser]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
