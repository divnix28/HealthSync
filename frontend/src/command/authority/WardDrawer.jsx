import { useState } from 'react';
import { Area, CartesianGrid, ComposedChart, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { getResources, simulate } from '../api';
import { useData } from '../../shared/useData';
import { Status } from '../../shared/ui';
import ResourceTable from '../ResourceTable';
import { TIERS } from './WardMap';

function Sandbox({ wardId, disease }) {
  const [p, setP] = useState({ extra_beds: 0, containment_strength: 0, intervention_start_day: 1 });
  const sim = useData(() => simulate({ ward_id: wardId, disease, ...p }), [wardId, disease, p.extra_beds, p.containment_strength, p.intervention_start_day], 0);
  const rows = (sim.data?.baseline || []).map((b, i) => ({ day: b.day ?? i + 1, base: b.cases, after: sim.data.intervention?.[i]?.cases, baseIcu: b.icu_occupancy_pct, afterIcu: sim.data.intervention?.[i]?.icu_occupancy_pct }));
  const chart = (a, b, title) => (
    <><h4 className="mt-2 text-sm">{title}</h4><ResponsiveContainer height={160}><LineChart data={rows}><XAxis dataKey="day" /><YAxis width={32} /><Tooltip /><Legend />
      <Line dataKey={a} name="No action" stroke="#d7263d" dot={false} /><Line dataKey={b} name="With plan" stroke="#0f6b70" dot={false} /></LineChart></ResponsiveContainer></>
  );
  const slider = (k, text, min, max, step) => (
    <label className="block text-sm">{text}: <b>{p[k]}</b>
      <input type="range" className="w-full accent-brand" {...{ min, max, step }} defaultValue={p[k]} onPointerUp={(e) => setP({ ...p, [k]: +e.target.value })} onKeyUp={(e) => setP({ ...p, [k]: +e.target.value })} /></label>
  );
  return (
    <section><h3 className="font-semibold">What if we act?</h3>
      {slider('extra_beds', 'Extra overflow beds', 0, 100, 5)}
      {slider('containment_strength', 'Containment and fogging (%)', 0, 100, 10)}
      {slider('intervention_start_day', 'Start on day', 1, 14, 1)}
      <Status q={sim}>{chart('base', 'after', 'Projected cases')}{chart('baseIcu', 'afterIcu', 'ICU occupancy (%)')}</Status>
    </section>
  );
}
export default function WardDrawer({ ward, forecast, disease, onClose }) {
  const res = useData(() => getResources(ward.ward_id, disease), [ward.ward_id, disease]);
  const series = (forecast?.forecast || forecast?.series || []).map((d) => ({ ...d, day: d.day ?? d.date, band: [d.p10, d.p90] }));
  return (
    <aside className="fixed inset-y-0 right-0 z-[1500] w-full max-w-md space-y-4 overflow-auto bg-white p-4 shadow-2xl">
      <button className="btn-ghost" onClick={onClose}>Close</button>
      <header><h2 className="text-xl font-semibold">{ward.ward_name || ward.ward_id}</h2>
        <p className="text-sm">Zone {ward.zone_no ?? '–'} <span className="ml-2 rounded px-2 py-0.5 text-white" style={{ background: TIERS[forecast?.risk_tier]?.[0] || '#64748b' }}>{TIERS[forecast?.risk_tier]?.[1] || 'No forecast'}</span></p></header>
      <section><h3 className="font-semibold">Expected cases</h3>
        {series.length ? <ResponsiveContainer height={200}><ComposedChart data={series}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="day" /><YAxis width={32} /><Tooltip />
          <Area dataKey="band" name="Likely range" stroke="none" fill="#0f6b70" fillOpacity={0.18} /><Line dataKey="p50" name="Expected" stroke="#0f6b70" dot={false} /></ComposedChart></ResponsiveContainer> : <p className="text-sm">No forecast series yet.</p>}</section>
      <section><h3 className="font-semibold">Why this alert</h3>
        <ul className="list-disc pl-5 text-sm">{(forecast?.drivers || forecast?.shap_reasons || []).slice(0, 3).map((d, i) => <li key={i}>{typeof d === 'string' ? d : d.reason}</li>)}</ul></section>
      <section><h3 className="font-semibold">Supplies and beds needed</h3><Status q={res}>{res.data && <ResourceTable data={res.data} />}</Status></section>
      <Sandbox key={ward.ward_id + disease} wardId={ward.ward_id} disease={disease} />
    </aside>
  );
}
