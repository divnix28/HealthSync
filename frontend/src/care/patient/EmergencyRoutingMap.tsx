import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import { getCarePatientId } from '../adapters/authAdapter';
import {
  fetchRankedHospitals,
  fetchRegionMeta,
  reserveHospitalBed,
} from '../adapters/careApi';
import type {
  Coordinates,
  HospitalRoutingResponse,
  NeedType,
  RankedHospitalItem,
  RegionMetaResponse,
  ReserveBedResponse,
  SelectedLocation,
  TriageAssessResponse,
} from '../adapters/types';
import {
  escapeHtml,
  formatCountdown,
  formatDateTime,
  formatNeedLabel,
  formatRoutingSource,
  humanizeCode,
  regionBBoxToLeafletBounds,
  toLeafletLatLng,
} from './utils';

export interface EmergencyRoutingMapProps {
  triageResult: TriageAssessResponse;
  location: SelectedLocation | null;
  regionMeta: RegionMetaResponse | null;
  onRegionMetaLoaded?: (meta: RegionMetaResponse) => void;
  onRetakeCheck?: () => void;
  onSwitchToTeleConsult?: () => void;
}

const NEED_OPTIONS: { value: NeedType; label: string }[] = [
  { value: 'icu', label: 'ICU Bed' },
  { value: 'general', label: 'General Bed' },
  { value: 'oxygen', label: 'Oxygen Support' },
];

function inferDefaultNeed(triage: TriageAssessResponse): NeedType {
  const flags = new Set(triage.red_flags_triggered);
  if (flags.has('oxygen_saturation_below_92')) return 'oxygen';
  if (
    flags.has('severe_breathing_distress') ||
    flags.has('chest_pain_or_pressure') ||
    flags.has('unresponsive_or_seizure') ||
    flags.has('persistent_high_fever_with_bleeding') ||
    flags.has('persistent_high_fever_with_bleeding_or_confusion') ||
    triage.risk_score >= 75
  ) {
    return 'icu';
  }
  return 'general';
}

export const EmergencyRoutingMap: React.FC<EmergencyRoutingMapProps> = ({
  triageResult,
  location,
  regionMeta,
  onRegionMetaLoaded,
  onRetakeCheck,
  onSwitchToTeleConsult,
}) => {
  const [need, setNeed] = useState<NeedType>(() => inferDefaultNeed(triageResult));
  const [originCoords, setOriginCoords] = useState<Coordinates | null>(
    location?.coordinates ?? regionMeta?.centroid ?? null,
  );
  const [originIsFallback, setOriginIsFallback] = useState(
    !location || location.source === 'region_fallback',
  );

  const [routingData, setRoutingData] = useState<HospitalRoutingResponse | null>(
    null,
  );
  const [selectedHospitalId, setSelectedHospitalId] = useState<string | null>(
    null,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [reservingHospitalId, setReservingHospitalId] = useState<string | null>(
    null,
  );
  const [reservation, setReservation] = useState<ReserveBedResponse | null>(null);
  const [reservedHospitalName, setReservedHospitalName] = useState<string>('');
  const [conflictBanner, setConflictBanner] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const overlayLayerRef = useRef<L.LayerGroup | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);

  // Tick countdown timer when a bed reservation is held
  useEffect(() => {
    if (!reservation) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [reservation]);

  // Synchronize origin coordinates dynamically (patient location -> region-meta centroid; ZERO hardcoding)
  useEffect(() => {
    if (location?.coordinates) {
      setOriginCoords(location.coordinates);
      setOriginIsFallback(location.source === 'region_fallback');
      return;
    }
    if (regionMeta?.centroid) {
      setOriginCoords(regionMeta.centroid);
      setOriginIsFallback(true);
      return;
    }

    let cancelled = false;
    fetchRegionMeta()
      .then((meta) => {
        if (cancelled) return;
        onRegionMetaLoaded?.(meta);
        setOriginCoords(meta.centroid);
        setOriginIsFallback(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMessage(
          err instanceof ApiError
            ? `Unable to resolve region center: ${err.detail}`
            : 'Location is missing and region defaults could not be loaded.',
        );
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [location, onRegionMetaLoaded, regionMeta]);

  const loadHospitals = useCallback(async () => {
    if (!originCoords) return;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setIsLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetchRankedHospitals(
        originCoords.lat,
        originCoords.lng,
        need,
        controller.signal,
      );
      setRoutingData(response);
      setSelectedHospitalId((prev) => {
        if (prev && response.hospitals.some((h) => h.hospital_id === prev)) {
          return prev;
        }
        return response.hospitals[0]?.hospital_id ?? null;
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setRoutingData(null);
      setErrorMessage(
        err instanceof ApiError
          ? err.detail
          : 'Unable to fetch nearby emergency hospitals right now.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, [need, originCoords]);

  useEffect(() => {
    void loadHospitals();
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [loadHospitals]);

  const hospitals = routingData?.hospitals ?? [];
  const selectedHospital = useMemo(
    () => hospitals.find((h) => h.hospital_id === selectedHospitalId) ?? null,
    [hospitals, selectedHospitalId],
  );

  const hasOriginCoords = originCoords !== null;

  // Initialize Leaflet map strictly with dynamic center (no hardcoded city lat/lng)
  useEffect(() => {
    if (!mapContainerRef.current || !hasOriginCoords || !originCoords) return;
    if (mapInstanceRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: toLeafletLatLng(originCoords),
      zoom: 12,
      scrollWheelZoom: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const bboxBounds = regionBBoxToLeafletBounds(regionMeta?.bbox);
    if (bboxBounds && !location?.coordinates) {
      map.fitBounds(bboxBounds, { padding: [24, 24] });
    }

    overlayLayerRef.current = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
      overlayLayerRef.current = null;
    };
    // Only initialize once when origin becomes available; overlay effect handles recentering.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasOriginCoords]);

  // Draw patient marker, ranked hospital markers, and GeoJSON route polyline ([lng, lat] via L.geoJSON)
  useEffect(() => {
    const map = mapInstanceRef.current;
    const layer = overlayLayerRef.current;
    if (!map || !layer || !originCoords) return;

    layer.clearLayers();
    const fitPoints: L.LatLngExpression[] = [toLeafletLatLng(originCoords)];

    // Patient marker using Leaflet [lat, lng]
    const patientIcon = L.divIcon({
      className: 'healthsync-patient-marker',
      html: `<div style="width:18px;height:18px;border-radius:9999px;background:#0284c7;border:3px solid #ffffff;box-shadow:0 0 0 5px rgba(2,132,199,0.28);"></div>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });

    L.marker(toLeafletLatLng(originCoords), { icon: patientIcon })
      .bindPopup(
        `<strong>${escapeHtml(
          location?.label ?? 'Selected origin',
        )}</strong><br/>${originIsFallback ? 'Region default center' : 'Your location'}`,
      )
      .addTo(layer);

    // Selected hospital GeoJSON route polyline (native L.geoJSON respects [lng, lat] order)
    let routeBounds: L.LatLngBounds | null = null;
    if (
      selectedHospital?.route_geojson &&
      selectedHospital.route_geojson.coordinates.length >= 2
    ) {
      const geoLayer = L.geoJSON(selectedHospital.route_geojson as GeoJSON.GeoJsonObject, {
        style: {
          color: '#e11d48',
          weight: 5,
          opacity: 0.9,
          lineJoin: 'round',
          lineCap: 'round',
        },
      }).addTo(layer);

      const candidateBounds = geoLayer.getBounds();
      if (candidateBounds.isValid()) {
        routeBounds = candidateBounds;
      }
    }

    // Ranked hospital markers using Leaflet [lat, lng]
    hospitals.forEach((hospital, index) => {
      const rank = index + 1;
      const isSelected = hospital.hospital_id === selectedHospitalId;
      const markerLatLng = toLeafletLatLng(hospital.location);
      fitPoints.push(markerLatLng);

      const bg = isSelected ? '#be123c' : '#0f766e';
      const scale = isSelected ? 'transform:scale(1.12);' : '';
      const badgeHtml = `<div style="${scale}display:flex;align-items:center;gap:4px;background:${bg};color:#fff;padding:3px 8px;border-radius:9999px;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 8px rgba(15,23,42,0.3);white-space:nowrap;">#${rank} · ${hospital.available_capacity} free</div>`;

      const icon = L.divIcon({
        className: 'healthsync-hospital-marker',
        html: badgeHtml,
        iconSize: [74, 26],
        iconAnchor: [37, 13],
      });

      const marker = L.marker(markerLatLng, { icon }).addTo(layer);
      marker.bindPopup(
        `<div style="min-width:170px;">
          <strong>#${rank} ${escapeHtml(hospital.name)}</strong><br/>
          <span>${hospital.available_capacity} / ${hospital.total_capacity} ${escapeHtml(formatNeedLabel(hospital.need))} free</span><br/>
          <span>ETA: ${Math.round(hospital.eta_minutes)} min (${hospital.distance_km.toFixed(1)} km)</span>
        </div>`,
      );
      marker.on('click', () => {
        setSelectedHospitalId(hospital.hospital_id);
      });
    });

    if (routeBounds) {
      routeBounds.extend(toLeafletLatLng(originCoords));
      if (selectedHospital) {
        routeBounds.extend(toLeafletLatLng(selectedHospital.location));
      }
      map.fitBounds(routeBounds, { padding: [40, 40], maxZoom: 15 });
    } else if (fitPoints.length > 1) {
      map.fitBounds(L.latLngBounds(fitPoints), { padding: [40, 40], maxZoom: 14 });
    } else {
      map.setView(toLeafletLatLng(originCoords), 13);
    }
  }, [
    hospitals,
    location?.label,
    originCoords,
    originIsFallback,
    selectedHospital,
    selectedHospitalId,
  ]);

  const handleReserveBed = async (hospital: RankedHospitalItem) => {
    if (reservingHospitalId || hospital.available_capacity <= 0) return;

    setReservingHospitalId(hospital.hospital_id);
    setConflictBanner(null);
    setErrorMessage(null);

    const patientRef = getCarePatientId();
    try {
      const response = await reserveHospitalBed({
        hospital_id: hospital.hospital_id,
        need,
        hold_minutes: 15,
        triage_session_id: triageResult.triage_session_id,
        ...(patientRef ? { patient_ref: patientRef } : {}),
      });
      setReservation(response);
      setReservedHospitalName(hospital.name);
      setSelectedHospitalId(hospital.hospital_id);
      void loadHospitals();
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) {
        setConflictBanner(
          `The last open ${formatNeedLabel(need)} at ${hospital.name} was just taken by another patient. Availability has been refreshed automatically — please hold a bed at the next top-ranked hospital.`,
        );
        // Automatically refresh available hospitals on HTTP 409 Conflict
        void loadHospitals();
      } else {
        setErrorMessage(
          err instanceof ApiError
            ? err.detail
            : 'Unable to hold the bed right now. Please retry or call the hospital directly.',
        );
      }
    } finally {
      setReservingHospitalId(null);
    }
  };

  const holdCountdown = reservation
    ? formatCountdown(reservation.expires_at, nowMs)
    : null;

  return (
    <div className="space-y-5">
      {/* Emergency outcome banner */}
      <section
        aria-label="Urgent emergency guidance"
        className="rounded-2xl border border-rose-300 bg-rose-50 p-5 shadow-sm"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-rose-600 px-2.5 py-0.5 text-xs font-bold text-white">
                Urgent Emergency Care
              </span>
              {triageResult.safety_floor_triggered && (
                <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-semibold text-rose-800 ring-1 ring-rose-300">
                  Safety floor escalated
                </span>
              )}
              <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-medium text-rose-900 ring-1 ring-rose-200">
                Urgency index: {Math.round(triageResult.risk_score)}/100
              </span>
            </div>

            <h2 className="text-lg font-semibold text-rose-950">
              Seek in-person emergency evaluation right away
            </h2>
            <p className="text-sm leading-relaxed text-rose-900">
              {triageResult.patient_guidance}
            </p>
            <p className="text-xs font-medium text-rose-800">
              {triageResult.recommended_action}
            </p>

            {triageResult.red_flags_triggered.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5 pt-1">
                {triageResult.red_flags_triggered.map((flag) => (
                  <span
                    key={flag}
                    className="rounded-full bg-rose-200/70 px-2.5 py-0.5 text-[11px] font-semibold text-rose-950"
                  >
                    {humanizeCode(flag)}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap gap-2">
            {onRetakeCheck && (
              <button
                type="button"
                onClick={onRetakeCheck}
                className="rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100"
              >
                Re-check symptoms
              </button>
            )}
            {onSwitchToTeleConsult && (
              <button
                type="button"
                onClick={onSwitchToTeleConsult}
                className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                View tele-consult doctors
              </button>
            )}
          </div>
        </div>

        <p className="mt-3 border-t border-rose-200/80 pt-2.5 text-[11px] text-rose-950/80">
          <strong>Non-diagnostic disclaimer:</strong> {triageResult.disclaimer}
        </p>
      </section>

      {/* Active 15-minute bed reservation card */}
      {reservation && holdCountdown && (
        <section
          role="status"
          aria-live="polite"
          className={`rounded-2xl border p-5 shadow-sm ${
            holdCountdown.expired
              ? 'border-amber-300 bg-amber-50'
              : 'border-emerald-300 bg-emerald-50'
          }`}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold text-white ${
                    holdCountdown.expired ? 'bg-amber-600' : 'bg-emerald-600'
                  }`}
                >
                  {holdCountdown.expired ? 'Hold Expired' : 'Bed Held (15 min)'}
                </span>
                <span className="font-mono text-xs text-slate-700">
                  Ref: {reservation.reservation_id}
                </span>
              </div>
              <h3 className="mt-1.5 text-base font-semibold text-slate-900">
                {formatNeedLabel(reservation.need)} at{' '}
                {reservedHospitalName || reservation.hospital_id}
              </h3>
              <p className="mt-0.5 text-xs text-slate-700">
                Expires at {formatDateTime(reservation.expires_at)} •{' '}
                {reservation.remaining_available} remaining free after your hold
              </p>
            </div>
            <div className="text-right">
              <div
                className={`font-mono text-lg font-bold ${
                  holdCountdown.expired
                    ? 'text-amber-800'
                    : holdCountdown.urgent
                      ? 'text-rose-700'
                      : 'text-emerald-800'
                }`}
              >
                {holdCountdown.label}
              </div>
              <span className="text-[11px] text-slate-600">
                Present this hold reference on arrival
              </span>
            </div>
          </div>
        </section>
      )}

      {/* Main Emergency Routing Map & Ranked Hospitals */}
      <section
        aria-label="Live Emergency Hospital Map and Capacity"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Ranked Emergency Hospitals & Live Route
            </h3>
            <p className="text-xs text-slate-600">
              Sorted by real driving ETA and confirmed free capacity.
              {originIsFallback ? ' Centered on region default center — refine your location above for exact street ETA.' : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1"
              role="group"
              aria-label="Select required hospital capacity"
            >
              {NEED_OPTIONS.map((opt) => {
                const active = need === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setNeed(opt.value)}
                    aria-pressed={active}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      active
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'text-slate-700 hover:bg-white/70'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => void loadHospitals()}
              disabled={isLoading || !originCoords}
              className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {isLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        {routingData?.osrm_degraded && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
            Live road-time service is temporarily degraded. Displaying fallback
            estimated driving ETAs ({routingData.routing_strategy.replace(/_/g, ' ')}).
          </div>
        )}

        {conflictBanner && (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-950"
          >
            {conflictBanner}
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
          >
            {errorMessage}
          </div>
        )}

        <div className="mt-4 grid gap-4 lg:grid-cols-5">
          {/* Interactive Leaflet Map */}
          <div className="lg:col-span-3">
            {originCoords ? (
              <div
                ref={mapContainerRef}
                aria-label="Emergency routing map"
                className="h-[360px] w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100 lg:h-[460px]"
              />
            ) : (
              <div className="flex h-[360px] items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 text-sm text-slate-500">
                Loading region map…
              </div>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-sky-600" />
                Your origin
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-rose-700" />
                Selected hospital & route
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-teal-700" />
                Alternative ranked hospitals
              </span>
            </div>
          </div>

          {/* Ranked hospital cards */}
          <div className="flex max-h-[460px] flex-col gap-3 overflow-y-auto pr-1 lg:col-span-2">
            {isLoading ? (
              [0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="h-32 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
                />
              ))
            ) : hospitals.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-600">
                No hospitals currently report free {formatNeedLabel(need)} capacity.
                Try switching capacity type or refreshing.
              </div>
            ) : (
              hospitals.map((hospital, idx) => {
                const rank = idx + 1;
                const isSelected = hospital.hospital_id === selectedHospitalId;
                const isReserving = reservingHospitalId === hospital.hospital_id;
                const occupancyPct = Math.round(
                  Math.max(0, Math.min(1, hospital.occupancy_ratio)) * 100,
                );
                const free = hospital.available_capacity;

                return (
                  <article
                    key={hospital.hospital_id}
                    onClick={() => setSelectedHospitalId(hospital.hospital_id)}
                    className={`cursor-pointer rounded-xl border p-4 transition ${
                      isSelected
                        ? 'border-rose-400 bg-rose-50/50 shadow-sm'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold text-white ${
                              isSelected ? 'bg-rose-600' : 'bg-slate-700'
                            }`}
                          >
                            {rank}
                          </span>
                          <h4 className="text-sm font-semibold text-slate-900">
                            {hospital.name}
                          </h4>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500">
                          {formatRoutingSource(hospital.routing_source)}
                        </p>
                      </div>

                      <div className="text-right">
                        <div className="text-sm font-bold text-slate-900">
                          {Math.round(hospital.eta_minutes)} min
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {hospital.distance_km.toFixed(1)} km
                        </div>
                      </div>
                    </div>

                    {/* Confirmed free beds & occupancy */}
                    <div className="mt-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-700">
                          Confirmed free {formatNeedLabel(hospital.need)}
                        </span>
                        <span
                          className={`font-semibold ${
                            free <= 2 ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {free} / {hospital.total_capacity}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className={`h-full rounded-full transition-all ${
                            occupancyPct >= 90
                              ? 'bg-rose-500'
                              : occupancyPct >= 75
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${occupancyPct}%` }}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={free <= 0 || Boolean(reservingHospitalId)}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleReserveBed(hospital);
                      }}
                      className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-rose-700 focus:outline-none focus:ring-2 focus:ring-rose-500 focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isReserving ? (
                        <>
                          <span
                            className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"
                            aria-hidden="true"
                          />
                          Holding bed…
                        </>
                      ) : free > 0 ? (
                        'Hold Bed (15 min)'
                      ) : (
                        'No Beds Free'
                      )}
                    </button>
                  </article>
                );
              })
            )}
          </div>
        </div>
      </section>
    </div>
  );
};
