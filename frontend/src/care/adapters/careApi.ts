/**
 * Typed API service layer for Patient Care (Deliverable 1).
 *
 * All endpoint paths match the city-agnostic backend contract.
 * Response normalizers handle minor envelope differences safely across pods
 * while keeping strict TypeScript types for UI components.
 */

import { apiRequest } from './apiClient';
import type {
  AvailableDoctorsResponse,
  BookConsultationRequest,
  BookConsultationResponse,
  CompleteConsultationRequest,
  CompleteConsultationResponse,
  ConsentAuditLogEntry,
  ConsentStatus,
  DoctorQueueResponse,
  HospitalRoutingResponse,
  LocalitySearchResult,
  NeedType,
  PatientConsentsResponse,
  PatientConsentToken,
  PharmacyDailyLogBatchRequest,
  PharmacyDailyLogEntry,
  PharmacyDailyLogResponse,
  RegionMetaResponse,
  ReserveBedRequest,
  ReserveBedResponse,
  ResolvedWardResponse,
  RevokeConsentResponse,
  TriageAssessRequest,
  TriageAssessResponse,
} from './types';

// ---------------------------------------------------------------------------
// Geo & Location Resolution (Member 3)
// ---------------------------------------------------------------------------

export async function fetchRegionMeta(
  signal?: AbortSignal,
): Promise<RegionMetaResponse> {
  return apiRequest<RegionMetaResponse>('/api/v1/geo/region-meta', { signal });
}

export async function resolveWardByCoordinates(
  lat: number,
  lng: number,
  signal?: AbortSignal,
): Promise<ResolvedWardResponse> {
  return apiRequest<ResolvedWardResponse>('/api/v1/geo/resolve-ward', {
    query: { lat, lng },
    signal,
  });
}

function normalizeLocalityItem(raw: Record<string, unknown>): LocalitySearchResult | null {
  const wardId = typeof raw.ward_id === 'string' ? raw.ward_id.trim() : '';
  if (!wardId) return null;

  const localityName =
    (typeof raw.locality_name === 'string' && raw.locality_name.trim()) ||
    (typeof raw.display_name === 'string' && raw.display_name.trim()) ||
    (typeof raw.alias === 'string' && raw.alias.trim()) ||
    (typeof raw.name === 'string' && raw.name.trim()) ||
    (typeof raw.ward_name === 'string' && raw.ward_name.trim()) ||
    wardId;

  const wardName =
    typeof raw.ward_name === 'string' && raw.ward_name.trim()
      ? raw.ward_name.trim()
      : undefined;

  const matchAlias =
    typeof raw.match_alias === 'string' && raw.match_alias.trim()
      ? raw.match_alias.trim()
      : typeof raw.matched_alias === 'string' && raw.matched_alias.trim()
        ? raw.matched_alias.trim()
        : undefined;

  let centroid: { lat: number; lng: number } | undefined;
  const rawCentroid =
    (raw.centroid as Record<string, unknown> | undefined) ??
    (raw.location as Record<string, unknown> | undefined);
  if (
    rawCentroid &&
    typeof rawCentroid.lat === 'number' &&
    typeof rawCentroid.lng === 'number' &&
    Number.isFinite(rawCentroid.lat) &&
    Number.isFinite(rawCentroid.lng)
  ) {
    centroid = { lat: rawCentroid.lat, lng: rawCentroid.lng };
  }

  return {
    ward_id: wardId,
    locality_name: localityName,
    ward_name: wardName,
    match_alias: matchAlias,
    centroid,
  };
}

export async function searchLocalities(
  query: string,
  signal?: AbortSignal,
): Promise<LocalitySearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const payload = await apiRequest<
    | LocalitySearchResult[]
    | {
        results?: Record<string, unknown>[];
        wards?: Record<string, unknown>[];
        items?: Record<string, unknown>[];
      }
  >('/api/v1/geo/wards/search', {
    query: { q: trimmed },
    signal,
  });

  const list = Array.isArray(payload)
    ? payload
    : payload.results ?? payload.wards ?? payload.items ?? [];

  const normalized: LocalitySearchResult[] = [];
  for (const item of list) {
    if (item && typeof item === 'object') {
      const parsed = normalizeLocalityItem(item as unknown as Record<string, unknown>);
      if (parsed) normalized.push(parsed);
    }
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// Symptom Triage (Member 4)
// ---------------------------------------------------------------------------

export async function assessTriage(
  payload: TriageAssessRequest,
  signal?: AbortSignal,
): Promise<TriageAssessResponse> {
  return apiRequest<TriageAssessResponse>('/api/v1/triage/assess', {
    method: 'POST',
    body: payload,
    signal,
  });
}

// ---------------------------------------------------------------------------
// Cross-Hospital Doctor Discovery & Booking (Member 4)
// ---------------------------------------------------------------------------

export interface DoctorFilterParams {
  specialty?: string;
  language?: string;
  earliestBefore?: string;
}

export async function fetchAvailableDoctors(
  filters: DoctorFilterParams = {},
  signal?: AbortSignal,
): Promise<AvailableDoctorsResponse> {
  return apiRequest<AvailableDoctorsResponse>('/api/v1/doctors/available', {
    query: {
      specialty: filters.specialty,
      language: filters.language,
      earliest_before: filters.earliestBefore,
    },
    signal,
  });
}

export async function bookConsultation(
  payload: BookConsultationRequest,
  signal?: AbortSignal,
): Promise<BookConsultationResponse> {
  return apiRequest<BookConsultationResponse>('/api/v1/consultations/book', {
    method: 'POST',
    body: payload,
    signal,
  });
}

// ---------------------------------------------------------------------------
// Emergency Hospital Routing & 15-min Bed Hold (Member 4)
// ---------------------------------------------------------------------------

export async function fetchRankedHospitals(
  lat: number,
  lng: number,
  need: NeedType,
  signal?: AbortSignal,
): Promise<HospitalRoutingResponse> {
  return apiRequest<HospitalRoutingResponse>('/api/v1/routing/hospitals', {
    query: { lat, lng, need },
    signal,
    timeoutMs: 10_000,
  });
}

export async function reserveHospitalBed(
  payload: ReserveBedRequest,
  signal?: AbortSignal,
): Promise<ReserveBedResponse> {
  return apiRequest<ReserveBedResponse>('/api/v1/routing/reserve-bed', {
    method: 'POST',
    body: {
      ...payload,
      hold_minutes: payload.hold_minutes ?? 15,
    },
    signal,
  });
}

// ---------------------------------------------------------------------------
// Patient Privacy & Consent Control
// ---------------------------------------------------------------------------

function normalizeConsentStatus(raw: Record<string, unknown>): ConsentStatus {
  const statusStr = typeof raw.status === 'string' ? raw.status.toLowerCase() : '';
  if (raw.revoked_at || statusStr === 'revoked' || raw.is_revoked === true) {
    return 'revoked';
  }
  const expiresAt = typeof raw.expires_at === 'string' ? new Date(raw.expires_at).getTime() : NaN;
  if (statusStr === 'expired' || (Number.isFinite(expiresAt) && expiresAt <= Date.now())) {
    return 'expired';
  }
  return 'active';
}

function normalizeConsentToken(raw: Record<string, unknown>): PatientConsentToken | null {
  const tokenId =
    (typeof raw.token_id === 'string' && raw.token_id) ||
    (typeof raw.consent_token_id === 'string' && raw.consent_token_id) ||
    (typeof raw.id === 'string' && raw.id) ||
    '';
  const doctorId = typeof raw.doctor_id === 'string' ? raw.doctor_id : '';
  const expiresAt = typeof raw.expires_at === 'string' ? raw.expires_at : '';
  if (!tokenId || !expiresAt) return null;

  const rawScope = raw.scope ?? raw.scopes;
  const scope = Array.isArray(rawScope)
    ? rawScope.map((entry) => String(entry))
    : typeof rawScope === 'string' && rawScope.trim()
      ? rawScope.split(',').map((s) => s.trim())
      : undefined;

  return {
    token_id: tokenId,
    consultation_id:
      typeof raw.consultation_id === 'string' ? raw.consultation_id : null,
    doctor_id: doctorId || 'assigned_clinician',
    doctor_name:
      typeof raw.doctor_name === 'string' ? raw.doctor_name : null,
    hospital_id:
      typeof raw.hospital_id === 'string' ? raw.hospital_id : null,
    hospital_name:
      typeof raw.hospital_name === 'string' ? raw.hospital_name : null,
    scope,
    status: normalizeConsentStatus(raw),
    granted_at:
      typeof raw.granted_at === 'string'
        ? raw.granted_at
        : typeof raw.created_at === 'string'
          ? raw.created_at
          : null,
    expires_at: expiresAt,
    revoked_at: typeof raw.revoked_at === 'string' ? raw.revoked_at : null,
  };
}

function normalizeAuditEntry(
  raw: Record<string, unknown>,
  index: number,
): ConsentAuditLogEntry | null {
  const accessedAt =
    (typeof raw.accessed_at === 'string' && raw.accessed_at) ||
    (typeof raw.viewed_at === 'string' && raw.viewed_at) ||
    (typeof raw.timestamp === 'string' && raw.timestamp) ||
    (typeof raw.created_at === 'string' && raw.created_at) ||
    '';
  if (!accessedAt) return null;

  return {
    audit_id:
      (typeof raw.audit_id === 'string' && raw.audit_id) ||
      (typeof raw.id === 'string' && raw.id) ||
      `audit_${index}_${accessedAt}`,
    token_id:
      (typeof raw.token_id === 'string' && raw.token_id) ||
      (typeof raw.consent_token_id === 'string' && raw.consent_token_id) ||
      '',
    doctor_id:
      typeof raw.doctor_id === 'string' ? raw.doctor_id : 'unknown_doctor',
    doctor_name:
      typeof raw.doctor_name === 'string' ? raw.doctor_name : null,
    hospital_name:
      typeof raw.hospital_name === 'string' ? raw.hospital_name : null,
    action:
      (typeof raw.action === 'string' && raw.action) ||
      (typeof raw.event_type === 'string' && raw.event_type) ||
      'viewed_triage_summary',
    resource_type:
      typeof raw.resource_type === 'string' ? raw.resource_type : null,
    accessed_at: accessedAt,
    summary: typeof raw.summary === 'string' ? raw.summary : null,
  };
}

export async function fetchPatientConsents(
  signal?: AbortSignal,
): Promise<PatientConsentsResponse> {
  const raw = await apiRequest<Record<string, unknown> | unknown[]>(
    '/api/v1/patient/consents',
    { signal },
  );

  if (Array.isArray(raw)) {
    const consents: PatientConsentToken[] = [];
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const parsed = normalizeConsentToken(item as Record<string, unknown>);
        if (parsed) consents.push(parsed);
      }
    }
    return { consents, audit_log: [] };
  }

  const rawConsents =
    (raw.consents as unknown[]) ??
    (raw.active_consents as unknown[]) ??
    (raw.tokens as unknown[]) ??
    [];
  const rawAudit =
    (raw.audit_log as unknown[]) ??
    (raw.audit_logs as unknown[]) ??
    (raw.access_log as unknown[]) ??
    [];

  const consents: PatientConsentToken[] = [];
  if (Array.isArray(rawConsents)) {
    for (const item of rawConsents) {
      if (item && typeof item === 'object') {
        const parsed = normalizeConsentToken(item as Record<string, unknown>);
        if (parsed) consents.push(parsed);
      }
    }
  }

  const auditLog: ConsentAuditLogEntry[] = [];
  if (Array.isArray(rawAudit)) {
    rawAudit.forEach((item, idx) => {
      if (item && typeof item === 'object') {
        const parsed = normalizeAuditEntry(item as Record<string, unknown>, idx);
        if (parsed) auditLog.push(parsed);
      }
    });
  }

  auditLog.sort(
    (a, b) =>
      new Date(b.accessed_at).getTime() - new Date(a.accessed_at).getTime(),
  );

  return { consents, audit_log: auditLog };
}

export async function revokePatientConsent(
  tokenId: string,
  signal?: AbortSignal,
): Promise<RevokeConsentResponse> {
  return apiRequest<RevokeConsentResponse>(
    `/api/v1/patient/consents/${encodeURIComponent(tokenId)}/revoke`,
    {
      method: 'POST',
      signal,
    },
  );
}

// ---------------------------------------------------------------------------
// Unified Cross-Hospital Doctor Workspace (Member 4)
// ---------------------------------------------------------------------------

export async function fetchDoctorQueue(
  signal?: AbortSignal,
): Promise<DoctorQueueResponse> {
  return apiRequest<DoctorQueueResponse>('/api/v1/doctor/queue', { signal });
}

export async function completeConsultation(
  consultationId: string,
  payload: CompleteConsultationRequest,
  signal?: AbortSignal,
): Promise<CompleteConsultationResponse> {
  return apiRequest<CompleteConsultationResponse>(
    `/api/v1/consultations/${encodeURIComponent(consultationId)}/complete`,
    {
      method: 'POST',
      body: payload,
      signal,
    },
  );
}

// ---------------------------------------------------------------------------
// Offline-Ready Pharmacy / Lab Daily Log Sync (Member 4)
// ---------------------------------------------------------------------------

export async function submitPharmacyDailyLog(
  payload: PharmacyDailyLogEntry | PharmacyDailyLogBatchRequest,
  signal?: AbortSignal,
): Promise<PharmacyDailyLogResponse> {
  return apiRequest<PharmacyDailyLogResponse>('/api/v1/pharmacy/daily-log', {
    method: 'POST',
    body: payload,
    signal,
    timeoutMs: 15_000,
  });
}
