export const BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
const KEY = 'hs_token';
export const token = {
  get: () => sessionStorage.getItem(KEY),
  set: (t) => (t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY)),
};
/** request('/path', {method, body, headers}) with JWT and readable errors. */
export async function api(path, { method = 'GET', body, headers } = {}) {
  const t = token.get();
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(t && { Authorization: `Bearer ${t}` }), ...headers },
      body: body && JSON.stringify(body),
    });
  } catch { throw new Error('Cannot reach the server. Check that the backend is running.'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event('hs:unauthorized'));
    const msg = res.status === 401 ? 'Please sign in again.' : res.status === 403 && !data?.detail ? 'Your role cannot do this.' : data?.detail;
    throw Object.assign(new Error(typeof msg === 'string' ? msg : `Request failed (${res.status})`), { status: res.status });
  }
  return data;
}
