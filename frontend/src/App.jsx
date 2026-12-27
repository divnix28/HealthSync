import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import Shell, { HOME, LoginForm } from './shared/Shell';
import { useAuth } from './shared/AuthContext';
import { BASE, token } from './shared/api';
import DemoDrawer from './command/DemoDrawer';

const Authority = lazy(() => import('./command/authority/AuthorityDashboard'));
const Hospital = lazy(() => import('./command/hospital/HospitalDashboard'));

// Member 6 mount points: resolve automatically once /src/care is merged.
const care = import.meta.glob('./care/index.ts')['./care/index.ts'];
const Care = ({ name }) => {
  const { user } = useAuth();
  const [C] = useState(() => lazy(async () => {
    if (!care) return { default: () => <p className="card">This section is not merged yet.</p> };
    const m = await care();
    m.configureCareApiClient({ baseUrl: BASE });
    m.configureCareAuthAdapter({ getAccessToken: token.get, getCurrentSession: () => user && { ...user, userId: user.user_id, patientId: user.patient_id, displayName: user.name, token: token.get() } });
    return { default: m[name] };
  }));
  return <C />;
};
const Only = ({ role, children }) => {
  const { user } = useAuth();
  if (!user) return <div className="card mx-auto max-w-sm"><h1 className="mb-3 text-xl font-semibold">Sign in</h1><LoginForm /></div>;
  return user.role === role ? children : <p className="card">This screen needs a different role. Use “Switch demo role” above.</p>;
};
export default function App() {
  const { user, ready } = useAuth(); const go = useNavigate(); const { pathname } = useLocation();
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    const key = (e) => { if (e.ctrlKey && e.shiftKey && e.code === 'KeyD') { e.preventDefault(); setDemo((v) => !v); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  if (!ready) return <p className="p-4">Loading…</p>;
  const page = (role, el) => <Only role={role}>{el}</Only>;
  return (
    <Shell>
      <Suspense fallback={<p>Loading…</p>}>
        <Routes>
          <Route path="/authority/*" element={page('health_authority', <Authority />)} />
          <Route path="/hospital/*" element={page('hospital_doctor', <Hospital />)} />
          <Route path="/demo-sim" element={null} />
          <Route path="/patient/*" element={page('patient', <Care name="PatientCarePortal" />)} />
          <Route path="/doctor/*" element={page('hospital_doctor', <Care key="d" name="DoctorWorkspace" />)} />
          <Route path="/pharmacy/*" element={page('pharmacy_lab', <Care key="p" name="PharmacyInventoryApp" />)} />
          <Route path="*" element={<Navigate replace to={HOME[user?.role] || '/authority'} />} />
        </Routes>
      </Suspense>
      {(demo || pathname === '/demo-sim') && <DemoDrawer onClose={() => { setDemo(false); if (pathname === '/demo-sim') go('/'); }} />}
    </Shell>
  );
}
