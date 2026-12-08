import { createContext, useContext, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { startAuthentication } from '@simplewebauthn/browser';
import { api } from '../lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();

  useEffect(() => {
    api.get('/auth/csrf').catch(() => {});
  }, []);

  const {
    data: user,
    isLoading,
    error: authError,
    refetch,
  } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      try {
        const res = await api.get('/auth/me');
        return res.user;
      } catch (err) {
        if (err.status === 401) return null;
        throw err;
      }
    },
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const loginMutation = useMutation({
    mutationFn: (credentials) => api.post('/auth/login', credentials),
    onSuccess: (data) => {
      if (!data.requires2FA && data.user) {
        queryClient.setQueryData(['auth', 'me'], data.user);
        queryClient.invalidateQueries({ queryKey: ['profile'] });
        queryClient.invalidateQueries({ queryKey: ['jobs'] });
        queryClient.invalidateQueries({ queryKey: ['resumes'] });
      }
    },
  });

  const verify2faLoginMutation = useMutation({
    mutationFn: (payload) => api.post('/auth/2fa/verify-login', payload),
    onSuccess: (data) => {
      if (data.user) {
        queryClient.setQueryData(['auth', 'me'], data.user);
        queryClient.invalidateQueries({ queryKey: ['profile'] });
        queryClient.invalidateQueries({ queryKey: ['jobs'] });
        queryClient.invalidateQueries({ queryKey: ['resumes'] });
      }
    },
  });

  const passkeyLoginMutation = useMutation({
    mutationFn: async (email = '') => {
      const { challengeId, options } = await api.post('/passkeys/login/options', { email });
      const credential = await startAuthentication(options);
      return api.post('/passkeys/login/verify', { challengeId, credential });
    },
    onSuccess: (data) => {
      if (data.user) {
        queryClient.setQueryData(['auth', 'me'], data.user);
        queryClient.invalidateQueries({ queryKey: ['profile'] });
        queryClient.invalidateQueries({ queryKey: ['jobs'] });
        queryClient.invalidateQueries({ queryKey: ['resumes'] });
      }
    },
  });

  const registerMutation = useMutation({
    mutationFn: (payload) => api.post('/auth/register', payload),
    onSuccess: (data) => {
      if (data?.user) {
        queryClient.setQueryData(['auth', 'me'], data.user);
        queryClient.invalidateQueries({ queryKey: ['profile'] });
        queryClient.invalidateQueries({ queryKey: ['jobs'] });
        queryClient.invalidateQueries({ queryKey: ['resumes'] });
      }
    },
  });

  const logoutMutation = useMutation({
    mutationFn: () => api.post('/auth/logout'),
    onSuccess: () => {
      queryClient.setQueryData(['auth', 'me'], null);
      queryClient.clear();
    },
  });

  const logoutAllMutation = useMutation({
    mutationFn: () => api.post('/auth/logout-all'),
    onSuccess: () => {
      queryClient.setQueryData(['auth', 'me'], null);
      queryClient.clear();
    },
  });

  const panicMutation = useMutation({
    mutationFn: () => api.post('/account/panic'),
    onSuccess: () => {
      queryClient.setQueryData(['auth', 'me'], null);
      queryClient.clear();
    },
  });

  return (
    <AuthContext.Provider
      value={{
        user: user || null,
        isLoading,
        authError: authError || null,
        refetchUser: refetch,
        login: loginMutation.mutateAsync,
        verify2faLogin: verify2faLoginMutation.mutateAsync,
        loginWithPasskey: passkeyLoginMutation.mutateAsync,
        register: registerMutation.mutateAsync,
        logout: logoutMutation.mutateAsync,
        logoutAll: logoutAllMutation.mutateAsync,
        triggerPanic: panicMutation.mutateAsync,
        isLoggingOut: logoutMutation.isPending,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
