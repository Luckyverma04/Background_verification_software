import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  getCompanies,
  getMe,
  getToken,
  login as apiLogin,
  rememberCompany,
  setToken,
  setUnauthorizedHandler,
  signup as apiSignup,
  switchCompany as apiSwitchCompany,
} from "../api/client";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  // undefined = still checking the stored token, null = logged out
  const [user, setUser] = useState(() => (getToken() ? undefined : null));
  const [companies, setCompanies] = useState([]);
  const [workspaceKey, setWorkspaceKey] = useState(0);

  const loadCompanies = useCallback(() => {
    getCompanies()
      .then((res) => setCompanies(res?.companies || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setCompanies([]);
    });
    if (!getToken()) return undefined;
    let alive = true;
    getMe()
      .then((u) => {
        if (!alive) return;
        setUser(u);
        if (u?.companyId) rememberCompany(u.companyId);
        loadCompanies();
      })
      .catch(() => {
        if (alive) {
          setToken("");
          setUser(null);
        }
      });
    return () => { alive = false; };
  }, [loadCompanies]);

  const login = useCallback(async (email, password, companyId) => {
    const { token, user: u } = await apiLogin(email, password, companyId);
    setToken(token);
    setUser(u);
    if (u?.companyId) rememberCompany(u.companyId);
    setWorkspaceKey((k) => k + 1);
    loadCompanies();
    return u;
  }, [loadCompanies]);

  const signup = useCallback(async (payload) => {
    const { token, user: u } = await apiSignup(payload);
    setToken(token);
    setUser(u);
    if (u?.companyId) rememberCompany(u.companyId);
    setWorkspaceKey((k) => k + 1);
    loadCompanies();
    return u;
  }, [loadCompanies]);

  const switchCompany = useCallback(async (companyId) => {
    const { token, user: u } = await apiSwitchCompany(companyId);
    setToken(token);
    setUser(u);
    if (u?.companyId) rememberCompany(u.companyId);
    setWorkspaceKey((k) => k + 1);
    loadCompanies();
    return u;
  }, [loadCompanies]);

  const logout = useCallback(() => {
    setToken("");
    setUser(null);
    setCompanies([]);
  }, []);

  // after a password change the server issues a new token
  const replaceSession = useCallback(({ token, user: u }) => {
    setToken(token);
    setUser(u);
  }, []);

  const value = useMemo(
    () => ({ user, companies, workspaceKey, login, signup, switchCompany, logout, replaceSession }),
    [user, companies, workspaceKey, login, signup, switchCompany, logout, replaceSession]
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);
