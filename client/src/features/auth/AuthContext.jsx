import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { pauseDevice } from '../push/push.js';
import { ApiError, api, onUnauthorized, setCsrfToken } from '../../services/api.js';

const AuthContext = createContext(null);

/** Staff screens refresh the small counters (unread tickets) with /auth/me about every two minutes. */
const POLL_MS = 120_000;
const JITTER_MS = 30_000;
const isStaffRole = (role) => role === 'admin' || role === 'moderator';

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [mockMode, setMockMode] = useState(false);
  const [status, setStatus] = useState('loading'); // loading | ready

  const refresh = useCallback(async () => {
    try {
      const data = await api.get('/auth/me');
      setCsrfToken(data.csrfToken);
      setUser(data.user);
      setMockMode(Boolean(data.mockMode));
    } catch (err) {
      if (!(err instanceof ApiError) || err.status === 401) setUser(null);
    } finally {
      setStatus('ready');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/auth/me')
      .then((data) => {
        if (cancelled) return;
        setCsrfToken(data.csrfToken);
        setUser(data.user);
        setMockMode(Boolean(data.mockMode));
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      })
      .finally(() => {
        if (!cancelled) setStatus('ready');
      });
    const unsubscribe = onUnauthorized(() => setUser(null));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // Light poll: one /auth/me call every ~120 s (plus a random 0-30 s so devices drift apart), only while
  // the tab is visible, and it stops by itself when the session ends (401 clears the user). A change is
  // applied only when the data differs, so nothing re-renders for nothing.
  const role = user?.role;
  const pollTimer = useRef(null);
  useEffect(() => {
    if (!isStaffRole(role)) return undefined;
    let stopped = false;
    const schedule = () => {
      pollTimer.current = setTimeout(tick, POLL_MS + Math.random() * JITTER_MS);
    };
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState !== 'visible') return schedule();
      try {
        const data = await api.get('/auth/me');
        if (stopped) return;
        setCsrfToken(data.csrfToken);
        setUser((prev) => (JSON.stringify(prev) === JSON.stringify(data.user) ? prev : data.user));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          stopped = true;
          setUser(null);
          return;
        }
      }
      schedule();
    };
    schedule();
    return () => {
      stopped = true;
      clearTimeout(pollTimer.current);
    };
  }, [role]);

  // Returns the user, or { mfaRequired: true } when the admin account has
  // 2FA on (then verifyMfa(code) completes the sign-in).
  const login = useCallback(async (identifier, password) => {
    const data = await api.post('/auth/login', { identifier, password });
    if (data.mfaRequired) return { mfaRequired: true };
    setCsrfToken(data.csrfToken);
    setUser(data.user);
    setMockMode(Boolean(data.mockMode));
    return data.user;
  }, []);

  const verifyMfa = useCallback(async (code) => {
    const data = await api.post('/auth/2fa/verify', { code });
    setCsrfToken(data.csrfToken);
    setUser(data.user);
    setMockMode(Boolean(data.mockMode));
    return data;
  }, []);

  const logout = useCallback(async () => {
    // A shared computer must not keep ringing for someone who left. Never holds up signing out.
    await Promise.race([pauseDevice().catch(() => {}), new Promise((done) => setTimeout(done, 3000))]);
    try {
      await api.post('/auth/logout');
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo(
    () => ({ user, setUser, mockMode, status, login, verifyMfa, logout, refresh }),
    [user, mockMode, status, login, verifyMfa, logout, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
