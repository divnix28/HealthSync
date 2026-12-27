import { label } from './api';
// Accepts {horizons:{"7":{...},"14":{...}}} or {day_7:{...},day_14:{...}}
export default function ResourceTable({ data }) {
  const a = data.horizons?.['7'] || data.day_7 || {}, b = data.horizons?.['14'] || data.day_14 || {};
  const keys = Object.keys({ ...a, ...b }).filter((k) => typeof (a[k] ?? b[k]) === 'number');
  if (!keys.length) return <p className="text-sm">No demand forecast for this ward yet.</p>;
  return (
    <table className="w-full text-sm"><thead><tr className="text-left text-slate-500"><th>Need</th><th>7 days</th><th>14 days</th></tr></thead>
      <tbody>{keys.map((k) => <tr key={k} className="border-t"><td className="py-1">{label(k)}</td><td>{a[k] ?? '–'}</td><td>{b[k] ?? '–'}</td></tr>)}</tbody></table>
  );
}
