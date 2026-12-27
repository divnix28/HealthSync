import { useEffect, useState } from 'react';
import { api } from '../../shared/api';
import { useData } from '../../shared/useData';
import { Status } from '../../shared/ui';
import { getResources, label } from '../api';
import ResourceTable from '../ResourceTable';
import Transfers from './Transfers';

const left = (t, now) => { const s = Math.max(0, Math.floor((Date.parse(t) - now) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export default function HospitalDashboard() {
  const cap = useData(() => api('/api/v1/hospitals/my-capacity'), [], 10000);
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);
  const ward = cap.data?.ward_id;
  const res = useData(ward ? () => getResources(ward) : null, [ward]);
  const patch = async (field, value) => {
    setBusy(true); setErr('');
    try { await api('/api/v1/hospitals/my-capacity', { method: 'PATCH', body: { [field]: Math.max(0, value) } }); cap.reload(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const c = cap.data;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{c?.hospital_name || 'Hospital operations'}</h1>
      {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
      <Status q={cap}>{c && <>
        <div className="grid gap-3 md:grid-cols-3">{[['general', 'General beds'], ['icu', 'ICU beds'], ['oxygen', 'Oxygen cylinders']].map(([k, name]) => (
          <section key={k} className="card"><h2 className="font-semibold">{name}</h2>
            <p className="text-4xl">{c[k].available} <span className="text-sm">free, {c[k].held} held</span></p>
            {['occupied', 'total'].map((f) => <div key={f} className="mt-2 flex items-center gap-2 text-sm"><span className="mr-auto">{label(f)}: {c[k][f]}</span>
              {[-1, 1].map((d) => <button key={d} disabled={busy} aria-label={`${d > 0 ? 'Add' : 'Remove'} one ${f} ${name}`} className="btn-ghost w-10" onClick={() => patch(`${k}_${f}`, c[k][f] + d)}>{d > 0 ? '+' : '−'}</button>)}</div>)}
          </section>))}</div>
        <section className="card"><h2 className="font-semibold">Ambulance bed holds</h2>
          <div className="mt-2 flex flex-wrap gap-2">{c.active_reservations.filter((r) => Date.parse(r.expires_at) > now).map((r) => <span key={r.reservation_id} className="rounded-full bg-amber-100 px-3 py-1 text-sm">{label(r.need)} bed, {left(r.expires_at, now)} left</span>)}
            {!c.active_reservations.some((r) => Date.parse(r.expires_at) > now) && <p className="text-sm">No active holds.</p>}</div></section>
      </>}</Status>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card"><h2 className="font-semibold">Surge and supply forecast</h2>
          <Status q={res}>{res.data && <>{res.data.expected_cases != null && <p className="my-2">Expected incoming cases: <b>{res.data.expected_cases}</b></p>}<ResourceTable data={res.data} /></>}</Status></section>
        <Transfers />
      </div>
    </div>
  );
}
