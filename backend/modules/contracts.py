"""Shared constants, domain enums, coordinate rules, and Pydantic schemas for Member 4 workflows.

City-agnostic contract rules enforced across all modules:
  - Canonical `ward_id` is an arbitrary non-empty string read from `ops_wards` (no city prefixes).
  - Coordinates use explicit named `{ "lat": ..., "lng": ... }` JSON objects.
  - Strictly 3 target diseases: `dengue`, `respiratory`, `waterborne`.
  - No medical diagnoses are ever emitted by triage schemas.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal

try:
    from pydantic import BaseModel, ConfigDict, Field, model_validator

    PYDANTIC_V2 = True
except ImportError:  # pragma: no cover - allows importing pure constants without pydantic installed
    BaseModel = object  # type: ignore[assignment,misc]
    ConfigDict = dict  # type: ignore[assignment,misc]
    Field = lambda *args, **kwargs: None  # type: ignore[assignment]
    model_validator = lambda *args, **kwargs: (lambda fn: fn)  # type: ignore[assignment]
    PYDANTIC_V2 = False

# Canonical target diseases (matches /contracts/diseases.json and Member 1 schema)
DISEASES: tuple[str, ...] = ("dengue", "respiratory", "waterborne")
DiseaseType = Literal["dengue", "respiratory", "waterborne"]

# Triage urgency tiers (strictly non-diagnostic)
URGENCY_TIERS: tuple[str, ...] = (
    "self_care_monitor",
    "tele_consult_recommended",
    "urgent_er_routing",
)
UrgencyTier = Literal[
    "self_care_monitor",
    "tele_consult_recommended",
    "urgent_er_routing",
]

MANDATORY_TRIAGE_DISCLAIMER = (
    "This assessment provides urgency guidance only and is NOT a medical diagnosis. "
    "Only a qualified doctor can diagnose or prescribe treatment. If your symptoms worsen "
    "at any time, seek emergency medical care immediately."
)

# Hospital routing capacity needs
NEED_TYPES: tuple[str, ...] = ("icu", "general", "oxygen")
NeedType = Literal["icu", "general", "oxygen"]

# Stock rebalancing supply types
SUPPLY_TYPES: tuple[str, ...] = (
    "oxygen_cylinders",
    "iv_fluids",
    "antipyretics",
    "ors",
    "inhalers",
)
SupplyType = Literal[
    "oxygen_cylinders",
    "iv_fluids",
    "antipyretics",
    "ors",
    "inhalers",
]

# Member 1 analytics_signals_daily leading metric columns
PHARMACY_OTC_METRICS: tuple[str, ...] = (
    "otc_paracetamol",
    "otc_ors",
    "otc_inhalers",
    "otc_antibiotics",
)
LAB_SIGNAL_METRICS: tuple[str, ...] = (
    "lab_tests_total",
    "lab_positive_dengue",
    "lab_positive_respiratory",
    "lab_positive_waterborne",
)

# Demo severity levels mapped to continuous intensity multipliers
DEMO_SEVERITY_LEVELS: dict[str, float] = {
    "moderate": 1.0,
    "high": 1.75,
    "severe": 2.5,
}


class _StrictModel(BaseModel):  # type: ignore[misc]
    if PYDANTIC_V2:
        model_config = ConfigDict(extra="forbid", populate_by_name=True)


class Coordinates(_StrictModel):
    """Explicit named WGS-84 coordinate pair following the Coordinate Order Law."""

    lat: float = Field(..., ge=-90.0, le=90.0, description="Latitude in decimal degrees")
    lng: float = Field(..., ge=-180.0, le=180.0, description="Longitude in decimal degrees")


# ---------------------------------------------------------------------------
# Deliverable 1: Triage schemas
# ---------------------------------------------------------------------------

TemperatureBand = Literal["none", "low_grade", "moderate", "high", "very_high"]
SeverityLevel = Literal["none", "mild", "moderate", "severe"]
AgeGroup = Literal["infant", "child", "adult", "older_adult"]


class RespiratorySymptoms(_StrictModel):
    cough: SeverityLevel = "none"
    sore_throat: bool = False
    runny_nose_or_congestion: bool = False
    wheezing: bool = False
    shortness_of_breath: SeverityLevel = "none"
    chest_tightness: bool = False


class GIDehydrationSymptoms(_StrictModel):
    diarrhea_episodes_24h: int = Field(default=0, ge=0, le=50)
    vomiting_episodes_24h: int = Field(default=0, ge=0, le=50)
    abdominal_pain: SeverityLevel = "none"
    unable_to_keep_fluids: bool = False
    dark_or_minimal_urine: bool = False
    dizziness_on_standing: bool = False


class VectorPainSymptoms(_StrictModel):
    body_ache_or_joint_pain: SeverityLevel = "none"
    retro_orbital_pain: bool = False
    skin_rash: bool = False
    chills: bool = False
    fatigue: SeverityLevel = "none"


class RedFlagSigns(_StrictModel):
    severe_breathing_distress: bool = False
    persistent_high_fever_with_bleeding: bool = False
    confusion_or_altered_mental_status: bool = False
    severe_dehydration: bool = False
    chest_pain_or_pressure: bool = False
    bleeding_gums_or_nose: bool = False
    oxygen_saturation_below_92: bool = False
    unresponsive_or_seizure: bool = False


class TriageAssessRequest(_StrictModel):
    fever_duration_days: int = Field(default=0, ge=0, le=60)
    temperature_band: TemperatureBand = "none"
    respiratory_symptoms: RespiratorySymptoms = Field(default_factory=RespiratorySymptoms)
    gi_dehydration_symptoms: GIDehydrationSymptoms = Field(default_factory=GIDehydrationSymptoms)
    vector_pain_symptoms: VectorPainSymptoms = Field(default_factory=VectorPainSymptoms)
    red_flag_signs: RedFlagSigns = Field(default_factory=RedFlagSigns)
    age_group: AgeGroup = "adult"
    has_comorbidities: bool = False
    pregnant: bool = False
    ward_id: str | None = Field(default=None, min_length=1, max_length=64)
    location: Coordinates | None = None
    patient_id: str | None = Field(default=None, min_length=1, max_length=128)
    symptom_onset_date: date | None = None

    if PYDANTIC_V2:
        @model_validator(mode="after")
        def _require_ward_or_location(self) -> "TriageAssessRequest":
            if not self.ward_id and self.location is None:
                raise ValueError("Provide either canonical `ward_id` or `location: {lat, lng}`.")
            return self


class TriageClinicalSummary(_StrictModel):
    urgency_tier: UrgencyTier
    risk_score: float = Field(..., ge=0.0, le=100.0)
    fever_summary: str
    symptom_groups_present: list[str]
    red_flags_triggered: list[str]
    safety_floor_triggered: bool
    age_group: AgeGroup
    has_comorbidities: bool
    recommended_care_window: str
    notes_for_clinician: list[str]


class TriageAssessResponse(_StrictModel):
    triage_session_id: str
    ward_id: str
    urgency_tier: UrgencyTier
    risk_score: float = Field(..., ge=0.0, le=100.0)
    safety_floor_triggered: bool
    red_flags_triggered: list[str]
    patient_guidance: str
    recommended_action: str
    disclaimer: str = MANDATORY_TRIAGE_DISCLAIMER
    clinical_summary: TriageClinicalSummary
    signal_emitted: bool
    signal_status: str
    created_at: datetime


# ---------------------------------------------------------------------------
# Deliverable 2: Hospital routing & capacity schemas
# ---------------------------------------------------------------------------

class GeoJSONLineString(_StrictModel):
    type: Literal["LineString"] = "LineString"
    coordinates: list[list[float]] = Field(..., description="Array of [lng, lat] pairs")


class RankedHospitalItem(_StrictModel):
    hospital_id: str
    name: str
    ward_id: str
    location: Coordinates
    need: NeedType
    available_capacity: int = Field(..., ge=0)
    total_capacity: int = Field(..., ge=0)
    occupancy_ratio: float = Field(..., ge=0.0, le=1.0)
    distance_km: float = Field(..., ge=0.0)
    eta_minutes: float = Field(..., ge=0.0)
    routing_source: Literal["osrm", "cached_matrix", "haversine_fallback"]
    optimization_score: float
    route_geojson: GeoJSONLineString


class HospitalRoutingResponse(_StrictModel):
    origin: Coordinates
    need: NeedType
    osrm_degraded: bool
    routing_strategy: str
    evaluated_count: int
    hospitals: list[RankedHospitalItem]


class ReserveBedRequest(_StrictModel):
    hospital_id: str = Field(..., min_length=1, max_length=128)
    need: NeedType
    patient_ref: str | None = Field(default=None, max_length=128)
    triage_session_id: str | None = Field(default=None, max_length=128)
    hold_minutes: int = Field(default=15, ge=5, le=60)


class ReserveBedResponse(_StrictModel):
    reservation_id: str
    hospital_id: str
    need: NeedType
    status: str
    hold_minutes: int
    expires_at: datetime
    remaining_available: int = Field(..., ge=0)


class CapacityBucket(_StrictModel):
    total: int = Field(..., ge=0)
    occupied: int = Field(..., ge=0)
    held: int = Field(..., ge=0)
    available: int = Field(..., ge=0)


class ActiveReservationItem(_StrictModel):
    reservation_id: str
    need: NeedType
    status: str
    expires_at: datetime
    triage_session_id: str | None = None


class HospitalCapacityResponse(_StrictModel):
    hospital_id: str
    hospital_name: str
    ward_id: str
    general: CapacityBucket
    icu: CapacityBucket
    oxygen: CapacityBucket
    active_reservations: list[ActiveReservationItem]
    updated_at: datetime


class HospitalCapacityPatchRequest(_StrictModel):
    general_total: int | None = Field(default=None, ge=0)
    general_occupied: int | None = Field(default=None, ge=0)
    icu_total: int | None = Field(default=None, ge=0)
    icu_occupied: int | None = Field(default=None, ge=0)
    oxygen_total: int | None = Field(default=None, ge=0)
    oxygen_occupied: int | None = Field(default=None, ge=0)


# ---------------------------------------------------------------------------
# Deliverable 3: Cross-hospital doctor network & tele-consultation schemas
# ---------------------------------------------------------------------------

class DoctorAvailabilityItem(_StrictModel):
    doctor_id: str
    name: str
    specialty: str
    languages: list[str]
    hospital_id: str
    hospital_name: str
    ward_id: str
    earliest_slot_id: str | None = None
    earliest_slot_start: datetime | None = None
    earliest_slot_end: datetime | None = None
    available_slot_count: int = Field(..., ge=0)


class AvailableDoctorsResponse(_StrictModel):
    count: int
    doctors: list[DoctorAvailabilityItem]


class BookConsultationRequest(_StrictModel):
    doctor_id: str = Field(..., min_length=1, max_length=128)
    slot_id: str = Field(..., min_length=1, max_length=128)
    patient_id: str | None = Field(default=None, min_length=1, max_length=128)
    triage_session_id: str | None = Field(default=None, min_length=1, max_length=128)
    reason_for_visit: str | None = Field(default=None, max_length=500)


class BookConsultationResponse(_StrictModel):
    consultation_id: str
    doctor_id: str
    hospital_id: str
    slot_id: str
    slot_start: datetime
    slot_end: datetime
    jitsi_room_url: str
    consent_token_id: str
    consent_expires_at: datetime
    triage_summary_attached: bool
    status: str


class DoctorQueueItem(_StrictModel):
    consultation_id: str
    patient_ref: str
    hospital_id: str
    slot_start: datetime
    slot_end: datetime
    status: str
    jitsi_room_url: str
    consent_active: bool
    consent_expires_at: datetime | None = None
    triage_summary: dict[str, Any] | None = None


class DoctorQueueResponse(_StrictModel):
    doctor_id: str
    count: int
    queue: list[DoctorQueueItem]


class PrescriptionItem(_StrictModel):
    medication: str = Field(..., min_length=1, max_length=200)
    dosage: str = Field(..., min_length=1, max_length=120)
    frequency: str = Field(..., min_length=1, max_length=120)
    duration_days: int = Field(..., ge=1, le=365)
    instructions: str | None = Field(default=None, max_length=400)


class CompleteConsultationRequest(_StrictModel):
    clinical_notes: str = Field(..., min_length=1, max_length=4000)
    assessment_summary: str = Field(..., min_length=1, max_length=1000)
    prescriptions: list[PrescriptionItem] = Field(default_factory=list)
    follow_up_days: int | None = Field(default=None, ge=1, le=180)
    referral_needed: bool = False


class CompleteConsultationResponse(_StrictModel):
    consultation_id: str
    prescription_id: str
    status: str
    consent_closed: bool
    completed_at: datetime


# ---------------------------------------------------------------------------
# Deliverable 4: Pharmacy/Lab offline sync & stock rebalancing schemas
# ---------------------------------------------------------------------------

class PharmacyDailyLogEntry(_StrictModel):
    idempotency_key: str = Field(..., min_length=1, max_length=128)
    record_date: date
    ward_id: str | None = Field(
        default=None,
        description="Optional; must match auth profile's verified ward_id if supplied.",
    )
    otc_paracetamol: int = Field(default=0, ge=0)
    otc_ors: int = Field(default=0, ge=0)
    otc_inhalers: int = Field(default=0, ge=0)
    otc_antibiotics: int = Field(default=0, ge=0)
    lab_tests_total: int = Field(default=0, ge=0)
    lab_positive_dengue: int = Field(default=0, ge=0)
    lab_positive_respiratory: int = Field(default=0, ge=0)
    lab_positive_waterborne: int = Field(default=0, ge=0)
    inventory_on_hand: dict[str, int] = Field(default_factory=dict)

    if PYDANTIC_V2:
        @model_validator(mode="after")
        def _check_positive_lab_bounds(self) -> "PharmacyDailyLogEntry":
            positives = (
                self.lab_positive_dengue
                + self.lab_positive_respiratory
                + self.lab_positive_waterborne
            )
            if positives > self.lab_tests_total:
                raise ValueError(
                    "Sum of positive rapid-test counts cannot exceed `lab_tests_total`."
                )
            for item_key, qty in self.inventory_on_hand.items():
                if qty < 0:
                    raise ValueError(f"inventory_on_hand['{item_key}'] cannot be negative.")
            return self


class PharmacyDailyLogBatchRequest(_StrictModel):
    entries: list[PharmacyDailyLogEntry] = Field(..., min_length=1, max_length=500)


class SignalQuarantineDetail(_StrictModel):
    metric: str
    value: int
    status: Literal["accepted", "quarantined"]
    reason: str | None = None
    modified_z_score: float | None = None
    baseline_median: float | None = None


class PharmacyDailyLogResultItem(_StrictModel):
    idempotency_key: str
    record_date: date
    ward_id: str
    status: Literal["accepted", "duplicate_skipped", "quarantined", "partial_quarantine"]
    inventory_updated: bool
    quarantined_metrics: list[SignalQuarantineDetail] = Field(default_factory=list)
    signal_results: list[SignalQuarantineDetail] = Field(default_factory=list)
    reason: str | None = None


class PharmacyDailyLogResponse(_StrictModel):
    facility_id: str
    ward_id: str
    processed_count: int
    accepted_count: int
    duplicate_count: int
    quarantined_count: int
    results: list[PharmacyDailyLogResultItem]


class TransferRequestCreate(_StrictModel):
    request_type: Literal["deficit", "surplus"]
    item_type: SupplyType
    quantity: int = Field(..., gt=0)
    days_of_cover_remaining: float = Field(..., ge=0.0)
    daily_burn_rate: float | None = Field(default=None, ge=0.0)
    opt_in_buffer_sharing: bool = True
    notes: str | None = Field(default=None, max_length=400)


class TransferRequestResponse(_StrictModel):
    transfer_id: str
    facility_id: str
    facility_type: str
    ward_id: str
    request_type: Literal["deficit", "surplus"]
    item_type: SupplyType
    quantity: int
    days_of_cover_remaining: float
    status: str
    created_at: datetime


class TransferMatchItem(_StrictModel):
    match_id: str
    deficit_transfer_id: str
    surplus_transfer_id: str
    item_type: SupplyType
    from_facility_id: str
    from_facility_name: str
    from_ward_id: str
    to_facility_id: str
    to_facility_name: str
    to_ward_id: str
    recommended_quantity: int = Field(..., gt=0)
    distance_km: float = Field(..., ge=0.0)
    eta_minutes: float = Field(..., ge=0.0)
    routing_source: Literal["osrm", "cached_matrix", "haversine_fallback"]
    deficit_days_of_cover: float
    donor_days_of_cover_after: float
    match_cost: float
    match_score: float


class TransferMatchesResponse(_StrictModel):
    item_type: SupplyType | None = None
    match_count: int
    matches: list[TransferMatchItem]
    unmatched_deficit_ids: list[str]


class TransferAcceptRequest(_StrictModel):
    surplus_transfer_id: str = Field(..., min_length=1, max_length=128)
    quantity: int = Field(..., gt=0)


class TransferAcceptResponse(_StrictModel):
    transfer_id: str
    surplus_transfer_id: str
    item_type: SupplyType
    quantity_transferred: int
    from_facility_id: str
    to_facility_id: str
    status: str
    confirmed_at: datetime


# ---------------------------------------------------------------------------
# Deliverable 5: Outbreak simulator engine schemas
# ---------------------------------------------------------------------------

class DemoInjectOutbreakRequest(_StrictModel):
    ward_id: str = Field(..., min_length=1, max_length=64)
    disease: DiseaseType
    severity: Literal["moderate", "high", "severe"] | float = "high"
    target_date: date | None = None

    if PYDANTIC_V2:
        @model_validator(mode="after")
        def _validate_severity_range(self) -> "DemoInjectOutbreakRequest":
            if isinstance(self.severity, (int, float)) and not (0.25 <= float(self.severity) <= 4.0):
                raise ValueError("Numeric severity multiplier must be between 0.25 and 4.0.")
            return self


class DemoInjectOutbreakResponse(_StrictModel):
    batch_id: str
    ward_id: str
    disease: DiseaseType
    severity_multiplier: float
    injected_date_range: list[str]
    env_rows_modified: int
    signal_rows_modified: int
    ml_recalculate_status: str
    before_summary: dict[str, Any]
    after_summary: dict[str, Any]


class DemoResetRequest(_StrictModel):
    batch_id: str | None = Field(default=None, max_length=128)


class DemoResetResponse(_StrictModel):
    restored_batches: list[str]
    env_rows_restored: int
    signal_rows_restored: int
    ml_recalculate_status: str
    after_reset_summary: dict[str, Any]


class DemoPresetsResponse(_StrictModel):
    region: str
    source_file: str
    presets: list[dict[str, Any]]
