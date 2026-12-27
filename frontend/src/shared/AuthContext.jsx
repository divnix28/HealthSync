import { createContext, useContext, useEffect, useState } from 'react';
import { api, token } from './api';
const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const logout = () => { token.set(null); setUser(null); };
  const me = () => api('/api/v1/auth/me').then((u) => { setUser(u); return u; });
  // ASSUMPTION (Member 3): JSON {username,password} -> {access_token}
  const login = async (username, password) => {
    const r = await api('/api/v1/auth/login', { method: 'POST', body: { username, password } });
    token.set(r.access_token);
    return me();
  };
  useEffect(() => {
    window.addEventListener('hs:unauthorized', logout);
    (token.get() ? me().catch(logout) : Promise.resolve()).finally(() => setReady(true));
    return () => window.removeEventListener('hs:unauthorized', logout);
  }, []);
  return <Ctx.Provider value={{ user, ready, login, logout }}>{children}</Ctx.Provider>;
}
