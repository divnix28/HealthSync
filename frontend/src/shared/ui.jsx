export const Status = ({ q, children }) => (
  <>
    {q.error && <p role="alert" className="my-2 rounded bg-red-50 p-2 text-sm text-red-800">{q.error} <button className="underline" onClick={q.reload}>Retry</button></p>}
    {q.loading ? <p className="text-sm text-slate-500">Loading…</p> : q.data && children}
  </>
);
