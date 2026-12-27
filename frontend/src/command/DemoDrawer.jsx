import { useState } from 'react';
import { api } from '../shared/api';
import { refreshAll, useData } from '../shared/useData';
import { DISEASES, getWards, label } from './api';

const Summary = ({ title, data }) => <div><h4 className="text-sm font-semibold">{title}</h4><dl className="text-xs">{Object.entries(data || {}).map(([k, v]) => <div key={k}><dt className="inline text-slate-500">{label(k)}: </dt><dd className="inline break-all">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>)}</dl></div>;
export default function DemoDrawer({ onClose }) {
  const wards = useData(getWards, [], 0);
  const presets = useData(() => api('/api/v1/demo/presets'), [], 0);
  const [f, setF] = useState({ ward_id: '', disease: DISEASES[0], severity: 'high' });
  const [key, setKey] = useState(sessionStorage.getItem('hs_demo_key') || '');
  const [out, setOut] = useState(null), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const post = async (path, body) => {
    setBusy(true); setMsg('Running…'); sessionStorage.setItem('hs_demo_key', key);
    try { const r = await api(path, { method: 'POST', body, headers: { 'X-Demo-Key': key } }); setOut(r.before_summary ? r : null); setMsg(r.before_summary ? 'Outbreak injected.' : 'Baseline restored.'); }
    catch (e) { setMsg(e.message); }
    finally { setBusy(false); refreshAll(); }
  };
  const sel = (k, opts) => <select className="field" aria-label={label(k)} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
  return (
    <aside className="fixed inset-y-0 left-0 z-[2500] w-full max-w-sm space-y-3 overflow-auto bg-white p-4 shadow-2xl">
      <div className="flex justify-between"><h2 className="text-lg font-semibold">Outbreak simulator</h2><button className="underline" onClick={onClose}>Close</button></div>
      <input className="field" type="password" placeholder="Demo key" value={key} onChange={(e) => setKey(e.target.value)} />
      {(presets.data?.presets || []).map((p, i) => <button key={i} className="btn-ghost w-full text-left" onClick={() => setF({ ward_id: p.ward_id, disease: p.disease, severity: p.severity || 'high' })}>{p.label || p.title || p.name || `${label(p.disease)}, ${p.ward_id}`}</button>)}
      {presets.error && <p className="text-sm text-amber-800">Presets unavailable: {presets.error}</p>}
      {sel('ward_id', [['', 'Choose a ward'], ...(wards.data?.features || []).map(({ properties: p }) => [p.ward_id, `${p.ward_name || 'Ward'} (${p.ward_id})`])])}
      {sel('disease', DISEASES.map((d) => [d, label(d)]))}
      {sel('severity', ['moderate', 'high', 'severe'].map((d) => [d, label(d)]))}
      <button className="btn w-full" disabled={busy || !f.ward_id || !key} onClick={() => post('/api/v1/demo/inject-outbreak', f)}>Inject outbreak wave</button>
      <button className="btn-ghost w-full" disabled={busy || !key} onClick={() => post('/api/v1/demo/reset', {})}>Reset baseline</button>
      <p role="status" className="text-sm">{msg}</p>
      {out && <div className="grid grid-cols-2 gap-2"><Summary title="Before" data={out.before_summary} /><Summary title="After" data={out.after_summary} /></div>}
    </aside>
  );
}
