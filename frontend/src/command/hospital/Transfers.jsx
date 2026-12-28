import { useState } from 'react';
import { api } from '../../shared/api';
import { useData } from '../../shared/useData';
import { Status } from '../../shared/ui';
import { label } from '../api';
const ITEMS = ['oxygen_cylinders', 'iv_fluids', 'antipyretics', 'ors', 'inhalers'];
export default function Transfers() {
  const m = useData(() => api('/api/v1/transfers/matches'), []);
  const [f, setF] = useState({ request_type: 'deficit', item_type: ITEMS[0], quantity: 10, days_of_cover_remaining: 2 });
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const run = async (path, body, done) => { setBusy(true); try { await api(path, { method: 'POST', body }); setMsg(done); m.reload(); } catch (e) { setMsg(e.message); } finally { setBusy(false); } };
  const sel = (k, opts) => <select className="field" aria-label={label(k)} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{opts.map((o) => <option key={o} value={o}>{o === 'deficit' ? 'We are short' : o === 'surplus' ? 'We can spare' : label(o)}</option>)}</select>;
  const num = (k, text, min) => <label className="text-sm">{text}<input className="field" type="number" min={min} required value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return (
    <section className="card space-y-3"><h2 className="font-semibold">Inter-hospital transfers</h2>
      <form className="grid grid-cols-2 gap-2" onSubmit={(e) => { e.preventDefault(); run('/api/v1/transfers/request', { ...f, quantity: +f.quantity, days_of_cover_remaining: +f.days_of_cover_remaining }, 'Request posted.'); }}>
        {sel('request_type', ['deficit', 'surplus'])}{sel('item_type', ITEMS)}{num('quantity', 'Quantity', 1)}{num('days_of_cover_remaining', 'Days of stock left', 0)}
        <button disabled={busy} className="btn col-span-2">Post request</button>
      </form>
      {msg && <p role="status" className="text-sm">{msg}</p>}
      <Status q={m}>{m.data?.matches.length ? m.data.matches.map((x) => (
        <div key={x.match_id} className="border-t pt-2 text-sm"><b>{x.recommended_quantity} {label(x.item_type)}</b> from {x.from_facility_name} to {x.to_facility_name}, {x.distance_km.toFixed(1)} km, about {Math.round(x.eta_minutes)} min
          <button disabled={busy} className="btn ml-2" onClick={() => run(`/api/v1/transfers/${x.deficit_transfer_id}/accept`, { surplus_transfer_id: x.surplus_transfer_id, quantity: x.recommended_quantity }, 'Transfer confirmed.')}>Confirm transfer</button></div>)) : <p className="text-sm">No matches yet. Post a shortage or surplus above.</p>}</Status>
    </section>
  );
}
