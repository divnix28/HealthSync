/**
 * TypeScript contracts for HealthSync Patient Care (Member 6 — Deliverable 1).
 *
 * Strictly city-agnostic:
 *  - `ward_id` is an arbitrary canonical string read from backend APIs.
 *  - All JSON coordinates use explicit named `{ lat, lng }` objects.
 *  - GeoJSON LineString coordinates strictly remain `[lng, lat]` tuples.
 *  - Target diseases are strictly `dengue`, `respiratory`, `waterborne`.
 */

export type DiseaseId = 'dengue' | 'respiratory' | 'waterborne';

export const TARGET_DISEASES: readonly DiseaseId[] = [
  'dengue',
  'respiratory',
  'waterborne',
] as const;

export type UrgencyTier =
  | 'self_care_monitor'
  | 'tele_consult_recommended'
  | 'urgent_er_routing';

export type NeedType = 'icu' | 'general' | 'oxygen';

export type TemperatureBand =
  | 'none'
  | 'low_grade'
  | 'moderate'
  | 'high'
  | 'very_high';

export type SeverityLevel = 'none' | 'mild' | 'moderate' | 'severe';

export type AgeGroup = 'infant' | 'child' | 'adult' | 'older_adult';

export interface Coordinates {
  lat: number;
  lng: number;
}

/** GeoJSON LineString coordinate pair: strictly [lng, lat]. */
export type GeoJsonLngLat = [number, number];

export interface GeoJsonLineString {
  type: 'LineString';
  coordinates: GeoJsonLngLat[];
}

// ---------------------------------------------------------------------------
// Geo & Region Metadata (Member 3 endpoints)
// ---------------------------------------------------------------------------

export interface RegionBBox {
  min_lat: number;
  min_lng: number;
  max_lat: number;
  max_lng: number;
}

export interface RegionMetaResponse {
  region_name: string;
  ward_count: number;
  bbox: RegionBBox | [number, number, number, number];
  centroid: Coordinates;
}

export interface ResolvedWardResponse {
  ward_id: string;
  ward_name?: string;
  locality_name?: string;
  display_name?: string;
  location?: Coordinates;
}

export interface LocalitySearchResult {
  ward_id: string;
  locality_name: string;
  ward_name?: string;
  match_alias?: string;
  centroid?: Coordinates;
}

export type LocationSource = 'gps' | 'search' | 'region_fallback';

export interface SelectedLocation {
  ward_id: string;
  label: string;
  sublabel?: string;
  coordinates: Coordinates;
  source: LocationSource;
}

// ---------------------------------------------------------------------------
// Symptom Triage (matches Member 4 TriageAssessRequest / TriageAssessResponse)
// ---------------------------------------------------------------------------

export interface RespiratorySymptoms {
  cough: SeverityLevel;
  sore_throat: boolean;
  runny_nose_or_congestion: boolean;
  wheezing: boolean;
  shortness_of_breath: SeverityLevel;
  chest_tightness: boolean;
}

export interface GIDehydrationSymptoms {
  diarrhea_episodes_24h: number;
  vomiting_episodes_24h: number;
  abdominal_pain: SeverityLevel;
  unable_to_keep_fluids: boolean;
  dark_or_minimal_urine: boolean;
  dizziness_on_standing: boolean;
}

export interface VectorPainSymptoms {
  body_ache_or_joint_pain: SeverityLevel;
  retro_orbital_pain: boolean;
  skin_rash: boolean;
  chills: boolean;
  fatigue: SeverityLevel;
}

export interface RedFlagSigns {
  severe_breathing_distress: boolean;
  persistent_high_fever_with_bleeding: boolean;
  confusion_or_altered_mental_status: boolean;
  severe_dehydration: boolean;
  chest_pain_or_pressure: boolean;
  bleeding_gums_or_nose: boolean;
  oxygen_saturation_below_92: boolean;
  unresponsive_or_seizure: boolean;
}

export interface TriageAssessRequest {
  fever_duration_days: number;
  temperature_band: TemperatureBand;
  respiratory_symptoms: RespiratorySymptoms;
  gi_dehydration_symptoms: GIDehydrationSymptoms;
  vector_pain_symptoms: VectorPainSymptoms;
  red_flag_signs: RedFlagSigns;
  age_group: AgeGroup;
  has_comorbidities: boolean;
  pregnant: boolean;
  ward_id?: string | null;
  location?: Coordinates | null;
  patient_id?: string | null;
  symptom_onset_date?: string | null;
}

export interface TriageClinicalSummary {
  urgency_tier: UrgencyTier;
  risk_score: number;
  fever_summary: string;
  symptom_groups_present: string[];
  red_flags_triggered: string[];
  safety_floor_triggered: boolean;
  age_group: AgeGroup;
  has_comorbidities: boolean;
  recommended_care_window: string;
  notes_for_clinician: string[];
}

export interface TriageAssessResponse {
  triage_session_id: string;
  ward_id: string;
  urgency_tier: UrgencyTier;
  risk_score: number;
  safety_floor_triggered: boolean;
  red_flags_triggered: string[];
  patient_guidance: string;
  recommended_action: string;
  disclaimer: string;
  clinical_summary: TriageClinicalSummary;
  signal_emitted: boolean;
  signal_status: string;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Cross-Hospital Doctor Discovery & Booking (matches Member 4 schemas)
// ---------------------------------------------------------------------------

export interface DoctorAvailabilityItem {
  doctor_id: string;
  name: string;
  specialty: string;
  languages: string[];
  hospital_id: string;
  hospital_name: string;
  ward_id: string;
  earliest_slot_id: string | null;
  earliest_slot_start: string | null;
  earliest_slot_end: string | null;
  available_slot_count: number;
}

export interface AvailableDoctorsResponse {
  count: number;
  doctors: DoctorAvailabilityItem[];
}

export interface BookConsultationRequest {
  doctor_id: string;
  slot_id: string;
  patient_id?: string | null;
  triage_session_id?: string | null;
  reason_for_visit?: string | null;
}

export interface BookConsultationResponse {
  consultation_id: string;
  doctor_id: string;
  hospital_id: string;
  slot_id: string;
  slot_start: string;
  slot_end: string;
  jitsi_room_url: string;
  consent_token_id: string;
  consent_expires_at: string;
  triage_summary_attached: boolean;
  status: string;
}

// ---------------------------------------------------------------------------
// Emergency Hospital Routing & Bed Hold (matches Member 4 schemas)
// ---------------------------------------------------------------------------

export type RoutingSource = 'osrm' | 'cached_matrix' | 'haversine_fallback';

export interface RankedHospitalItem {
  hospital_id: string;
  name: string;
  ward_id: string;
  location: Coordinates;
  need: NeedType;
  available_capacity: number;
  total_capacity: number;
  occupancy_ratio: number;
  distance_km: number;
  eta_minutes: number;
  routing_source: RoutingSource;
  optimization_score: number;
  route_geojson: GeoJsonLineString;
}

export interface HospitalRoutingResponse {
  origin: Coordinates;
  need: NeedType;
  osrm_degraded: boolean;
  routing_strategy: string;
  evaluated_count: number;
  hospitals: RankedHospitalItem[];
}

export interface ReserveBedRequest {
  hospital_id: string;
  need: NeedType;
  patient_ref?: string | null;
  triage_session_id?: string | null;
  hold_minutes?: number;
}

export interface ReserveBedResponse {
  reservation_id: string;
  hospital_id: string;
  need: NeedType;
  status: string;
  hold_minutes: number;
  expires_at: string;
  remaining_available: number;
}

// ---------------------------------------------------------------------------
// Patient Privacy & Consent Control (GET /patient/consents + revoke)
// ---------------------------------------------------------------------------

export type ConsentStatus = 'active' | 'revoked' | 'expired';

export interface PatientConsentToken {
  token_id: string;
  consultation_id?: string | null;
  doctor_id: string;
  doctor_name?: string | null;
  hospital_id?: string | null;
  hospital_name?: string | null;
  scope?: string[];
  status: ConsentStatus;
  granted_at?: string | null;
  expires_at: string;
  revoked_at?: string | null;
}

export interface ConsentAuditLogEntry {
  audit_id: string;
  token_id: string;
  doctor_id: string;
  doctor_name?: string | null;
  hospital_name?: string | null;
  action: string;
  resource_type?: string | null;
  accessed_at: string;
  summary?: string | null;
}

export interface PatientConsentsResponse {
  consents: PatientConsentToken[];
  audit_log: ConsentAuditLogEntry[];
}

export interface RevokeConsentResponse {
  token_id: string;
  status: ConsentStatus;
  revoked_at: string;
}

// ---------------------------------------------------------------------------
// Unified Cross-Hospital Doctor Workspace (matches Member 4 schemas)
// ---------------------------------------------------------------------------

export interface DoctorQueueItem {
  consultation_id: string;
  patient_ref: string;
  hospital_id: string;
  slot_start: string;
  slot_end: string;
  status: string;
  jitsi_room_url: string;
  consent_active: boolean;
  consent_expires_at: string | null;
  triage_summary: TriageClinicalSummary | Record<string, unknown> | null;
}

export interface DoctorQueueResponse {
  doctor_id: string;
  count: number;
  queue: DoctorQueueItem[];
}

export interface PrescriptionItem {
  medication: string;
  dosage: string;
  frequency: string;
  duration_days: number;
  instructions?: string | null;
}

export interface CompleteConsultationRequest {
  clinical_notes: string;
  assessment_summary: string;
  prescriptions: PrescriptionItem[];
  follow_up_days?: number | null;
  referral_needed: boolean;
}

export interface CompleteConsultationResponse {
  consultation_id: string;
  prescription_id: string;
  status: string;
  consent_closed: boolean;
  completed_at: string;
}

// ---------------------------------------------------------------------------
// Offline-Ready Pharmacy / Lab Daily Log Sync (matches Member 4 schemas)
// ---------------------------------------------------------------------------

export interface PharmacyDailyLogEntry {
  idempotency_key: string;
  record_date: string;
  ward_id?: string | null;
  otc_paracetamol?: number;
  otc_ors?: number;
  otc_inhalers?: number;
  otc_antibiotics?: number;
  lab_tests_total?: number;
  lab_positive_dengue?: number;
  lab_positive_respiratory?: number;
  lab_positive_waterborne?: number;
  inventory_on_hand?: Record<string, number>;
}

export interface PharmacyDailyLogBatchRequest {
  entries: PharmacyDailyLogEntry[];
}

export interface SignalQuarantineDetail {
  metric: string;
  value: number;
  status: 'accepted' | 'quarantined';
  reason?: string | null;
  modified_z_score?: number | null;
  baseline_median?: number | null;
}

export type PharmacyLogSyncStatus =
  | 'accepted'
  | 'duplicate_skipped'
  | 'quarantined'
  | 'partial_quarantine';

export interface PharmacyDailyLogResultItem {
  idempotency_key: string;
  record_date: string;
  ward_id: string;
  status: PharmacyLogSyncStatus;
  inventory_updated: boolean;
  quarantined_metrics: SignalQuarantineDetail[];
  signal_results: SignalQuarantineDetail[];
  reason?: string | null;
}

export interface PharmacyDailyLogResponse {
  facility_id: string;
  ward_id: string;
  processed_count: number;
  accepted_count: number;
  duplicate_count: number;
  quarantined_count: number;
  results: PharmacyDailyLogResultItem[];
}
