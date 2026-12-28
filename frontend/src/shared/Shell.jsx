import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from './AuthContext';
export const HOME = { health_authority: '/authority', hospital_doctor: '/hospital', patient: '/patient', pharmacy_lab: '/pharmacy' };
const NAV = { health_authority: [['/authority', 'Ward map']], hospital_doctor: [['/hospital', 'Hospital operations'], ['/doctor', 'Doctor desk']], patient: [['/patient', 'My care']], pharmacy_lab: [['/pharmacy', 'Stock and daily log']] };
let accounts = [];
try { accounts = JSON.parse(import.meta.env.VITE_DEMO_ACCOUNTS || '[]'); } catch { /* ignore bad env */ }

export function LoginForm() {
  const { login } = useAuth(); const go = useNavigate();
  const [f, setF] = useState({ username: '', password: '' }); const [err, setErr] = useState('');
  const enter = (a) => login(a.username, a.password).then((u) => go(HOME[u.role] || '/'), (e) => setErr(e.message));
  return (
    <div className="space-y-2">
      {accounts.map((a) => <button key={a.label} className="btn-ghost w-full" onClick={() => enter(a)}>{a.label}</button>)}
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); enter(f); }}>
        {['username', 'password'].map((k) => <input key={k} className="field" aria-label={k} placeholder={k} type={k === 'password' ? k : 'text'} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />)}
        <button className="btn w-full">Sign in</button>
      </form>
      {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
    </div>
  );
}
export default function Shell({ children }) {
  const { user, logout } = useAuth(); const [open, setOpen] = useState(false);
  return (
    <div className="min-h-screen">
      <header className="flex flex-wrap items-center gap-4 bg-ink px-4 py-3 text-white">
        <strong className="text-lg">HealthSync</strong>
        <nav className="flex gap-3 text-sm">{(NAV[user?.role] || []).map(([to, l]) => <NavLink key={to} to={to} className={({ isActive }) => (isActive ? 'underline underline-offset-8' : 'opacity-75')}>{l}</NavLink>)}</nav>
        <button className="ml-auto text-sm underline" onClick={() => setOpen(!open)}>Switch demo role</button>
        {user && <button className="text-sm underline" onClick={logout}>Sign out</button>}
      </header>
      {open && <aside className="fixed right-0 top-0 z-[2000] h-full w-72 overflow-auto bg-white p-4 shadow-xl"><button className="mb-3 text-sm underline" onClick={() => setOpen(false)}>Close</button><LoginForm /></aside>}
      <main className="mx-auto max-w-7xl p-4">{children}</main>
    </div>
  );
}
