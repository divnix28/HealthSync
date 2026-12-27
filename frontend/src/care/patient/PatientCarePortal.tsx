import React, { useCallback, useEffect, useRef, useState } from 'react';
import { fetchRegionMeta } from '../adapters/careApi';
import type {
  BookConsultationResponse,
  RegionMetaResponse,
  SelectedLocation,
  TriageAssessResponse,
} from '../adapters/types';
import { DoctorDiscoveryFlow } from './DoctorDiscoveryFlow';
import { EmergencyRoutingMap } from './EmergencyRoutingMap';
import { LocationPicker } from './LocationPicker';
import { PrivacyConsentCard } from './PrivacyConsentCard';
import { SymptomCheckWizard } from './SymptomCheckWizard';

export interface PatientCarePortalProps {
  /** Optional pre-loaded region metadata from `/frontend/src/shared/`. */
  initialRegionMeta?: RegionMetaResponse | null;
  /** Optional pre-selected location from parent routing state. */
  initialLocation?: SelectedLocation | null;
}

type OutcomeOverride = 'tele_consult' | 'emergency' | null;

export const PatientCarePortal: React.FC<PatientCarePortalProps> = ({
  initialRegionMeta = null,
  initialLocation = null,
}) => {
  const [regionMeta, setRegionMeta] = useState<RegionMetaResponse | null>(
    initialRegionMeta,
  );
  const [location, setLocation] = useState<SelectedLocation | null>(
    initialLocation,
  );
  const [triageResult, setTriageResult] = useState<TriageAssessResponse | null>(
    null,
  );
  const [outcomeOverride, setOutcomeOverride] = useState<OutcomeOverride>(null);
  const [consentRefreshKey, setConsentRefreshKey] = useState(0);

  const locationSectionRef = useRef<HTMLDivElement | null>(null);
  const outcomeSectionRef = useRef<HTMLDivElement | null>(null);

  // Load city-neutral region metadata once so labels & fallback centroids are always dynamic
  useEffect(() => {
    if (regionMeta) return;
    const controller = new AbortController();
    fetchRegionMeta(controller.signal)
      .then((meta) => setRegionMeta(meta))
      .catch(() => {
        // LocationPicker handles missing region-meta gracefully when user clicks GPS fallback
      });
    return () => controller.abort();
  }, [regionMeta]);

  const scrollToLocation = useCallback(() => {
    locationSectionRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    });
  }, []);

  const handleTriageComplete = useCallback((result: TriageAssessResponse) => {
    setTriageResult(result);
    setOutcomeOverride(null);
    window.setTimeout(() => {
      outcomeSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    }, 60);
  }, []);

  const handleConsultationBooked = useCallback(
    (_booking: BookConsultationResponse) => {
      setConsentRefreshKey((prev) => prev + 1);
    },
    [],
  );

  const showEmergencyFlow =
    triageResult !== null &&
    (outcomeOverride === 'emergency' ||
      (outcomeOverride === null &&
        triageResult.urgency_tier === 'urgent_er_routing'));

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {/* City-neutral header */}
        <header className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-700">
              Patient Care & Safe Routing
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Care Guidance & Emergency Finder
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Check symptoms safely, connect with doctors across hospitals, or find the nearest emergency bed with live driving ETA.
            </p>
          </div>
          {regionMeta?.region_name && (
            <div className="inline-flex shrink-0 items-center gap-2 self-start rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm sm:self-auto">
              <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
              Active region: <strong className="text-slate-900">{regionMeta.region_name}</strong>
            </div>
          )}
        </header>

        {/* 1. City-neutral Location Picker */}
        <div ref={locationSectionRef}>
          <LocationPicker
            value={location}
            regionMeta={regionMeta}
            onChange={setLocation}
            onRegionMetaLoaded={setRegionMeta}
          />
        </div>

        {/* 2. Quick Symptom Check Wizard OR Active Outcome Flow */}
        <div ref={outcomeSectionRef}>
          {!triageResult ? (
            <SymptomCheckWizard
              location={location}
              onComplete={handleTriageComplete}
              onRequireLocation={scrollToLocation}
            />
          ) : showEmergencyFlow ? (
            <EmergencyRoutingMap
              triageResult={triageResult}
              location={location}
              regionMeta={regionMeta}
              onRegionMetaLoaded={setRegionMeta}
              onRetakeCheck={() => {
                setTriageResult(null);
                setOutcomeOverride(null);
              }}
              onSwitchToTeleConsult={() => setOutcomeOverride('tele_consult')}
            />
          ) : (
            <DoctorDiscoveryFlow
              triageResult={triageResult}
              onConsultationBooked={handleConsultationBooked}
              onSwitchToEmergency={() => setOutcomeOverride('emergency')}
              onRetakeCheck={() => {
                setTriageResult(null);
                setOutcomeOverride(null);
              }}
            />
          )}
        </div>

        {/* 3. Always-accessible Patient Privacy & Consent Control Card */}
        <PrivacyConsentCard refreshKey={consentRefreshKey} />
      </div>
    </div>
  );
};
