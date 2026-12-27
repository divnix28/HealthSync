import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import { getCareWardId } from '../adapters/authAdapter';
import { fetchResourceForecast } from '../adapters/careApi';
import { formatDateTime, humanizeCode } from '../patient/utils';
import { getPharmacyOfflineStore } from './offlineStore';

const DISEASE_TABS = [
  { key: 'all', label: 'All Diseases' },
  { key: 'dengue', label: 'Dengue' },
  { key: 'respiratory', label: 'Respiratory' },
  { key: 'waterborne', label: 'Waterborne' },
];

const FRIENDLY_RESOURCE_LABELS = {
  paracetamol: 'Paracetamol / Antipyretics',
  antipyretics: 'Paracetamol / Antipyretics',
  otc_paracetamol: 'Paracetamol / Antipyretics',
  ors: 'Oral Rehydration Salts (ORS)',
  otc_ors: 'Oral Rehydration Salts (ORS)',
  inhalers: 'Bronchodilator Inhalers',
  otc_inhalers: 'Bronchodilator Inhalers',
  antibiotics: 'Oral Antibiotics (Generic)',
  otc_antibiotics: 'Oral Antibiotics (Generic)',
  iv_fluids: 'IV Fluids',
  oxygen_cylinders: 'Oxygen Cylinders',
  rapid_test_kits: 'Rapid Diagnostic Test Kits',
  lab_test_kits: 'Rapid Diagnostic Test Kits',
  dengue_kits: 'Dengue Rapid Test Kits',
  respiratory_kits: 'Respiratory Test Kits',
  waterborne_kits: 'Waterborne Test Kits',
};

function labelResource(key) {
  return FRIENDLY_RESOURCE_LABELS[key] ?? humanizeCode(key);
}

function readValue(obj) {
  if (typeof obj === 'number' && Number.isFinite(obj)) {
    return { p50: Math.round(obj), p90: null };
  }
  if (obj && typeof obj === 'object') {
    const p50 =
      typeof obj.p50 === 'number'
        ? Math.round(obj.p50)
        : typeof obj.expected === 'number'
          ? Math.round(obj.expected)
          : typeof obj.demand === 'number'
            ? Math.round(obj.demand)
            : typeof obj.quantity === 'number'
              ? Math.round(obj.quantity)
              : null;
    const p90 =
      typeof obj.p90 === 'number'
        ? Math.round(obj.p90)
        : typeof obj.buffer === 'number'
          ? Math.round(obj.buffer)
          : typeof obj.upper === 'number'
            ? Math.round(obj.upper)
            : null;
    return { p50, p90 };
  }
  return { p50: null, p90: null };
}

/**
 * Normalize backend `/api/v1/forecasts/resources` envelopes into clean rows
 * with 7-day & 14-day P50/P90 buffers (never surfacing raw ML feature names).
 */
function normalizeForecastRows(data) {
  if (!data || typeof data !== 'object') return [];

  if (Array.isArray(data.items) || Array.isArray(data.resources)) {
    const arr = data.items ?? data.resources;
    return arr
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry) => {
        const key = String(entry.resource ?? entry.item ?? entry.name ?? 'supply');
        const h7 = readValue(entry.day_7 ?? entry.horizon_7 ?? entry.p50_7d ?? { p50: entry.d7_p50, p90: entry.d7_p90 });
        const h14 = readValue(entry.day_14 ?? entry.horizon_14 ?? entry.p50_14d ?? { p50: entry.d14_p50, p90: entry.d14_p90 });
        return {
          key,
          label: labelResource(key),
          d7P50: h7.p50,
          d7P90: h7.p90,
          d14P50: h14.p50,
          d14P90: h14.p90,
        };
      });
  }

  const h7Map = data.horizons?.['7'] ?? data.day_7 ?? data.horizon_7 ?? {};
  const h14Map = data.horizons?.['14'] ?? data.day_14 ?? data.horizon_14 ?? {};
  const p90h7Map = data.p90?.['7'] ?? data.day_7_p90 ?? {};
  const p90h14Map = data.p90?.['14'] ?? data.day_14_p90 ?? {};

  const keys = Array.from(new Set([...Object.keys(h7Map), ...Object.keys(h14Map)]));
  return keys
    .map((key) => {
      const v7 = readValue(h7Map[key]);
      const v14 = readValue(h14Map[key]);
      const p90_7 =
        v7.p90 !== null
          ? v7.p90
          : typeof p90h7Map[key] === 'number'
            ? Math.round(p90h7Map[key])
            : null;
      const p90_14 =
        v14.p90 !== null
          ? v14.p90
          : typeof p90h14Map[key] === 'number'
            ? Math.round(p90h14Map[key])
            : null;
      return {
        key,
        label: labelResource(key),
        d7P50: v7.p50,
        d7P90: p90_7,
        d14P50: v14.p50,
        d14P90: p90_14,
      };
    })
    .filter((row) => row.d7P50 !== null || row.d14P50 !== null);
}

function extractRationale(data) {
  if (!data || typeof data !== 'object') return null;
  if (typeof data.rationale === 'string' && data.rationale.trim()) {
    return data.rationale.trim();
  }
  if (typeof data.summary === 'string' && data.summary.trim()) {
    return data.summary.trim();
  }
  if (typeof data.explanation === 'string' && data.explanation.trim()) {
    return data.explanation.trim();
  }
  if (typeof data.surge_rationale === 'string' && data.surge_rationale.trim()) {
    return data.surge_rationale.trim();
  }
  return null;
}

export function RestockForecastPanel({ networkStatus }) {
  const [disease, setDisease] = useState('all');
  const [forecastData, setForecastData] = useState(null);
  const [cachedAt, setCachedAt] = useState(null);
  const [servingFromCache, setServingFromCache] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState(null);

  const wardId = getCareWardId();
  const cacheKey = `${wardId || 'region_default'}::${disease}`;

  const loadForecast = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    const store = await getPharmacyOfflineStore();

    // Hydrate cached forecast immediately for instant offline-first UX
    const cached = await store.getForecastCache(cacheKey);
    if (cached?.data) {
      setForecastData(cached.data);
      setCachedAt(cached.cached_at);
      setServingFromCache(true);
    }

    if (networkStatus === 'offline') {
      setIsLoading(false);
      if (!cached?.data) {
        setErrorMessage(
          'You are offline and no restock forecast has been cached for this filter yet. Connect once to save it locally.',
        );
      }
      return;
    }

    try {
      const fresh = await fetchResourceForecast({
        ward_id: wardId || undefined,
        disease,
      });
      const nowIso = new Date().toISOString();
      setForecastData(fresh);
      setCachedAt(nowIso);
      setServingFromCache(false);
      await store.putForecastCache({
        cache_key: cacheKey,
        ward_id: wardId || null,
        disease,
        data: fresh,
        cached_at: nowIso,
      });
    } catch (err) {
      if (cached?.data) {
        setServingFromCache(true);
      } else {
        setForecastData(null);
        setErrorMessage(
          err instanceof ApiError
            ? err.detail
            : 'Unable to load personalised restock forecast right now.',
        );
      }
    } finally {
      setIsLoading(false);
    }
  }, [cacheKey, disease, networkStatus, wardId]);

  useEffect(() => {
    void loadForecast();
  }, [loadForecast]);

  const rows = useMemo(() => normalizeForecastRows(forecastData), [forecastData]);
  const rationale = useMemo(() => extractRationale(forecastData), [forecastData]);

  return (
    <section
      aria-label="7-to-14-day personalised restock forecast"
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              7-to-14-Day Restock Forecast
            </h2>
            {wardId && (
              <span className="rounded-full bg-teal-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-teal-800 ring-1 ring-teal-200">
                Ward: {wardId}
              </span>
            )}
            {servingFromCache && cachedAt && (
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                Offline cache
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-600">
            Projected local demand and recommended P50 (expected) / P90 (safety buffer) stock levels for core OTC medicines &amp; rapid-test supplies.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {cachedAt && (
            <span className="text-[11px] text-slate-500">
              Last updated: {formatDateTime(cachedAt)}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadForecast()}
            disabled={isLoading || networkStatus === 'offline'}
            className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {isLoading ? 'Updating…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Disease selector tabs */}
      <div
        className="flex flex-wrap gap-1.5 rounded-xl bg-slate-100 p-1 sm:inline-flex"
        role="tablist"
        aria-label="Filter forecast by target disease"
      >
        {DISEASE_TABS.map((tab) => {
          const active = disease === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setDisease(tab.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                active
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {rationale && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs leading-relaxed text-sky-950">
          <strong className="font-semibold">Why stock is changing: </strong>
          {rationale}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900"
        >
          {errorMessage}
        </div>
      )}

      {isLoading && rows.length === 0 ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-12 animate-pulse rounded-xl bg-slate-100" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
          <p className="text-sm font-medium text-slate-700">
            No restock projection available for this area yet.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Keep submitting daily OTC and rapid-test logs to build local demand baselines.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[520px] divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Medicine / Supply</th>
                <th className="px-4 py-3">7-Day Expected (P50)</th>
                <th className="px-4 py-3">7-Day Buffer (P90)</th>
                <th className="px-4 py-3">14-Day Expected (P50)</th>
                <th className="px-4 py-3">14-Day Buffer (P90)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {rows.map((row) => (
                <tr key={row.key} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-semibold text-slate-900">
                    {row.label}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-800">
                    {row.d7P50 !== null ? row.d7P50 : '—'}
                  </td>
                  <td className="px-4 py-3 font-semibold text-teal-800">
                    {row.d7P90 !== null ? row.d7P90 : '—'}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-800">
                    {row.d14P50 !== null ? row.d14P50 : '—'}
                  </td>
                  <td className="px-4 py-3 font-semibold text-indigo-800">
                    {row.d14P90 !== null ? row.d14P90 : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-[11px] text-slate-500">
        P50 shows expected local demand; P90 adds a recommended safety cushion for sudden surges. Forecasts are cached locally so they stay readable offline.
      </p>
    </section>
  );
}
