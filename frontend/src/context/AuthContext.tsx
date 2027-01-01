import React, { createContext, useCallback, useContext, useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { User } from '../types';
import { getMyProfile, logoutApi } from '../api';

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  login: (token: string | null, user: User) => void;
  logout: () => void;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  token: null,
  isLoading: true,
  login: () => {},
  logout: () => {},
  refreshProfile: async () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(() => {
    const cached = localStorage.getItem('auth_user');
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch {
        localStorage.removeItem('auth_user');
        return null;
      }
    }
    return null;
  });
  const [isLoading, setIsLoading] = useState<boolean>(() => !localStorage.getItem('auth_user'));

  const logout = useCallback(() => {
    localStorage.removeItem('auth_token');
    localStorage.removeItem('auth_user');
    setToken(null);
    setUser(null);
    queryClient.clear();
    logoutApi().catch(() => {
      // ignore network errors on sign-out
    });
  }, [queryClient]);

  const login = useCallback(
    (_newToken: string | null, newUser: User) => {
      // Session is stored in HttpOnly cookie; never keep bearer JWT in localStorage
      localStorage.removeItem('auth_token');
      localStorage.setItem('auth_user', JSON.stringify(newUser));
      setToken(null);
      setUser(newUser);
      queryClient.clear();
    },
    [queryClient],
  );

  const refreshProfile = useCallback(async () => {
    try {
      const freshUser = await getMyProfile();
      setUser(freshUser);
      localStorage.setItem('auth_user', JSON.stringify(freshUser));
    } catch (err: any) {
      if (err?.response?.status === 401) {
        localStorage.removeItem('auth_token');
        localStorage.removeItem('auth_user');
        setToken(null);
        setUser(null);
        queryClient.clear();
      }
    } finally {
      setIsLoading(false);
    }
  }, [queryClient]);

  useEffect(() => {
    refreshProfile();
  }, [refreshProfile]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        login,
        logout,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
