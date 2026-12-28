import { useMemo, useState } from 'react';
import { DISEASES, getForecasts, getWards, label, searchWards } from '../api';
import { useData } from '../../shared/useData';
import { Status } from '../../shared/ui';
import WardMap, { TIERS } from './WardMap';
import WardDrawer from './WardDrawer';

export default function AuthorityDashboard() {
  const [disease, setDisease] = useState(DISEASES[0]);
  const [selected, setSelected] = useState(null);
  const [text, setText] = useState(''), [hits, setHits] = useState([]), [err, setErr] = useState('');
  const geo = useData(getWards, [], 0);
  const fc = useData(() => getForecasts(disease), [disease]);
  const byId = useMemo(() => Object.fromEntries((fc.data || []).map((w) => [w.ward_id, w])), [fc.data]);
  const tiers = useMemo(() => Object.fromEntries(Object.entries(byId).map(([k, v]) => [k, v.risk_tier])), [byId]);
  const ward = geo.data?.features.find((f) => f.properties.ward_id === selected)?.properties;
  const search = (e) => { e.preventDefault(); setErr(''); searchWards(text).then((r) => { setHits(r); if (!r.length) setErr('No ward matches that name.'); }, (x) => setErr(x.message)); };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-2xl font-semibold">Ward risk, next 7 to 14 days</h1>
        {DISEASES.map((d) => <button key={d} aria-pressed={d === disease} className={d === disease ? 'btn' : 'btn-ghost'} onClick={() => setDisease(d)}>{label(d)}</button>)}
      </div>
      <form onSubmit={search} className="flex gap-2"><input className="field max-w-xs" placeholder="Ward or locality" value={text} onChange={(e) => setText(e.target.value)} /><button className="btn">Find</button></form>
      {err && <p className="text-sm text-red-700">{err}</p>}
      <div className="flex flex-wrap gap-2">{hits.map((h) => <button key={h.ward_id + (h.name || '')} className="btn-ghost" onClick={() => { setSelected(h.ward_id); setHits([]); }}>{h.name || h.ward_name || h.ward_id}</button>)}</div>
      {fc.error && <Status q={fc} />}
      <Status q={geo}>{geo.data && <WardMap geo={geo.data} tiers={tiers} selected={selected} onSelect={setSelected} />}</Status>
      <ul className="flex flex-wrap gap-4 text-sm">{Object.entries(TIERS).map(([k, [c, l]]) => <li key={k}><span className="mr-1 inline-block h-3 w-3 align-middle" style={k === 'amber_spillover' ? { border: `2px dashed ${c}` } : { background: c }} />{l} ({Object.values(tiers).filter((t) => TIERS[t] === TIERS[k]).length})</li>)}</ul>
      {ward && <WardDrawer ward={ward} forecast={byId[selected]} disease={disease} onClose={() => setSelected(null)} />}
    </div>
  );
}
