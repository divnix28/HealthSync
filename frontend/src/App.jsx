import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import Shell, { HOME, LoginForm } from './shared/Shell';
import { useAuth } from './shared/AuthContext';
import { BASE, token } from './shared/api';
import { useData } from './shared/useData';
import DemoDrawer from './command/DemoDrawer';

const Authority = lazy(() => import('./command/authority/AuthorityDashboard'));
const Hospital = lazy(() => import('./command/hospital/HospitalDashboard'));

// Member 6 mount points: resolve automatically once /src/care is merged.
const care = import.meta.glob('./care/index.js')['./care/index.js'];
const Care = ({ name, ...props }) => {
  const { user } = useAuth();
  const userRef = useRef(user);
  userRef.current = user; // always the signed-in user, even after a role switch
  const [C] = useState(() => lazy(async () => {
    if (!care) return { default: () => <p className="card">This section is not merged yet.</p> };
    const m = await care();
    m.configureCareApiClient({ baseUrl: BASE });
    m.configureCareAuthAdapter({ getAccessToken: token.get, getCurrentSession: () => { const u = userRef.current; return u && { ...u, userId: u.user_id, patientId: u.patient_id, displayName: u.name, token: token.get() }; } });
    return { default: m[name] };
  }));
  return <C {...props} />;
};
// The room link comes from router state; doctors can also load it from their queue.
const Consult = ({ role }) => {
  const { id } = useParams(); const { state } = useLocation(); const go = useNavigate();
  const queue = useData(role === 'doctor' && !state?.jitsiRoomUrl && care ? () => care().then((m) => { m.configureCareApiClient({ baseUrl: BASE }); m.configureCareAuthAdapter({ getAccessToken: token.get, getCurrentSession: () => null }); return m.fetchDoctorQueue(); }) : null, [id], 0);
  const items = Array.isArray(queue.data) ? queue.data : queue.data?.queue || queue.data?.items || [];
  const item = items.find((x) => x.consultation_id === id);
  if (queue.loading) return <p>Loading…</p>;
  return <Care key={id} name="ConsultationRoomPage" consultationId={id} role={role} jitsiRoomUrl={state?.jitsiRoomUrl || item?.jitsi_room_url} onBack={() => go(role === 'doctor' ? '/doctor' : '/patient')} />;
};
const Only = ({ role, children }) => {
  const { user } = useAuth();
  if (!user) return <div className="card mx-auto max-w-sm"><h1 className="mb-3 text-xl font-semibold">Sign in</h1><LoginForm /></div>;
  return user.role === role ? <div key={user.user_id}>{children}</div> : <p className="card">This screen needs a different role. Use “Switch demo role” above.</p>;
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
          <Route path="/patient/consult/:id" element={page('patient', <Consult role="patient" />)} />
          <Route path="/doctor/consult/:id" element={page('hospital_doctor', <Consult role="doctor" />)} />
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
