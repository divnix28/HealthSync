// ONE place for response shapes. Members 2/3 have not pushed yet, so forecast shapes are assumptions (see README).
import wardsUrl from '../../../contracts/wards.geojson?url';
import { api } from '../shared/api';
const q = (o) => new URLSearchParams(o).toString();
const list = (r, ...keys) => (Array.isArray(r) ? r : keys.map((k) => r?.[k]).find(Array.isArray) || []);
export const getWards = () => fetch(wardsUrl).then((r) => r.json());
export const getForecasts = async (disease) => list(await api(`/api/v1/forecasts/wards?${q({ disease })}`), 'wards', 'forecasts', 'items');
export const getResources = (ward_id, disease) => api(`/api/v1/forecasts/resources?${q({ ward_id, ...(disease && { disease }) })}`);
export const simulate = (body) => api('/api/v1/forecasts/simulate-policy', { method: 'POST', body });
export const searchWards = async (s) => list(await api(`/api/v1/geo/wards/search?${q({ q: s })}`), 'results', 'wards', 'items');
export const DISEASES = ['dengue', 'respiratory', 'waterborne'];
export const label = (s) => String(s).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
