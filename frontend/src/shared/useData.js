import { useCallback, useEffect, useState } from 'react';
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('hs') : null;
export const refreshAll = () => { window.dispatchEvent(new Event('hs:refresh')); channel?.postMessage(1); };
channel?.addEventListener('message', () => window.dispatchEvent(new Event('hs:refresh')));
/** Loads data, reloads on demo events and every `every` ms. Pass fn=null to skip. */
export function useData(fn, deps, every = 30000) {
  const [state, set] = useState({ data: null, error: '', loading: !!fn });
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => { set({ data: null, error: '', loading: !!fn }); }, deps);
  useEffect(() => {
    if (!fn) return;
    let live = true;
    fn().then((data) => live && set({ data, error: '', loading: false }),
      (e) => live && set((s) => ({ ...s, error: e.message, loading: false })));
    return () => { live = false; };
  }, [...deps, n]);
  useEffect(() => {
    const id = every && setInterval(reload, every);
    window.addEventListener('hs:refresh', reload);
    return () => { clearInterval(id); window.removeEventListener('hs:refresh', reload); };
  }, [reload, every]);
  return { ...state, reload };
}
