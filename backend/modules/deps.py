"""Integration adapter for Member 3's core/db layer and Member 2's ML forecast service.

Strictly obeys Member 4 folder ownership: zero duplicated auth, DB engine, or
schema definitions inside `/backend/modules/`. When mounted inside the shared
repository, bind the concrete Member 3 adapter via `configure_provider(...)` or
let `DefaultMember3Provider` import Member 3's canonical symbols cleanly.

Member 3 interface contracts expected:
  - `require_role(*roles)` FastAPI dependency
  - `emit_anonymised_signal(ward_id, record_date, metric, value, facility_id=..., source=...)`
  - `issue_consent_token(patient_id, doctor_id, consultation_id, expires_at)`
  - `verify_consent_token(consultation_id, doctor_id)`
  - `close_consent_token(consultation_id)`
  - `reserve_bed_atomic(hospital_id, need, hold_minutes, patient_ref=..., triage_session_id=...)`
  - `book_doctor_slot_atomic(doctor_id, slot_id, patient_id, triage_session_id=..., reason=...)`
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Callable, Protocol, runtime_checkable

import requests

# ---------------------------------------------------------------------------
# Explicit domain exceptions used by routers to map HTTP status codes cleanly
# ---------------------------------------------------------------------------


class ModuleError(Exception):
    """Base error for workflow operations."""


class NotFoundError(ModuleError):
    """Resource not found (maps to HTTP 404)."""


class ConflictError(ModuleError):
    """Concurrency or state conflict (maps to HTTP 409)."""


class ForbiddenError(ModuleError):
    """Authorization or scope violation (maps to HTTP 403)."""


class UnauthorizedError(ModuleError):
    """Authentication failure (maps to HTTP 401)."""


class ValidationDomainError(ModuleError):
    """Domain validation error such as out-of-region coordinates (maps to HTTP 422/400)."""


class UpstreamServiceError(ModuleError):
    """Upstream ML/internal service error (maps to HTTP 502/503)."""


@dataclass(frozen=True)
class AuthenticatedUser:
    """Normalized authenticated principal returned by Member 3's RBAC dependency."""

    user_id: str
    role: str
    ward_id: str | None = None
    hospital_id: str | None = None
    facility_id: str | None = None
    facility_type: str | None = None  # "hospital" | "pharmacy" | "lab"
    doctor_id: str | None = None
    patient_id: str | None = None


@dataclass(frozen=True)
class RegionBBox:
    """Dynamic bounding box computed from `ops_wards` via PostGIS `ST_Extent(geom)`."""

    min_lat: float
    max_lat: float
    min_lng: float
    max_lng: float
    region_name: str = "unknown"
    ward_count: int = 0


# ---------------------------------------------------------------------------
# Provider Protocol — single seam between Member 4 workflows and Member 3 DB
# ---------------------------------------------------------------------------


@runtime_checkable
class WorkflowBackendProvider(Protocol):
    """Protocol satisfied by Member 3's DB/auth adapter (or test doubles)."""

    # --- Geography / region contracts ---
    def get_region_bbox(self) -> RegionBBox: ...
    def ward_exists(self, ward_id: str) -> bool: ...
    def resolve_ward_from_point(self, lat: float, lng: float) -> str: ...
    def get_active_region_name(self) -> str: ...

    # --- Privacy wall: anonymised analytics emission ---
    def emit_anonymised_signal(
        self,
        *,
        ward_id: str,
        record_date: date,
        metric: str,
        value: int,
        facility_id: str | None = None,
        source: str = "clinical_workflow",
    ) -> dict[str, Any]:
        """Strip PHI and pass signal through Member 1's sanitizer before writing analytics_*."""
        ...

    # --- Deliverable 1: Triage (phi_triage_sessions) ---
    def save_triage_session(self, record: dict[str, Any]) -> dict[str, Any]: ...
    def get_triage_session(self, triage_session_id: str) -> dict[str, Any] | None: ...

    # --- Deliverable 2: Routing & hospital capacity (ops_hospitals / ops_hospital_capacity) ---
    def list_hospitals_with_capacity(self, need: str) -> list[dict[str, Any]]: ...
    def get_road_distance_matrix(self) -> dict[tuple[str, str], dict[str, float]] | None: ...
    def reserve_bed_atomic(
        self,
        *,
        hospital_id: str,
        need: str,
        hold_minutes: int,
        patient_ref: str | None = None,
        triage_session_id: str | None = None,
    ) -> dict[str, Any]: ...
    def get_hospital_capacity(self, hospital_id: str) -> dict[str, Any]: ...
    def update_hospital_capacity(
        self,
        hospital_id: str,
        updates: dict[str, int],
    ) -> dict[str, Any]: ...

    # --- Deliverable 3: Doctors, consultations & consent (ops_doctors / phi_*) ---
    def list_available_doctors(
        self,
        *,
        specialty: str | None = None,
        language: str | None = None,
        earliest_before: datetime | None = None,
    ) -> list[dict[str, Any]]: ...
    def book_doctor_slot_atomic(
        self,
        *,
        doctor_id: str,
        slot_id: str,
        patient_id: str,
        triage_session_id: str | None = None,
        reason_for_visit: str | None = None,
        jitsi_room_url: str,
    ) -> dict[str, Any]: ...
    def issue_consent_token(
        self,
        *,
        patient_id: str,
        doctor_id: str,
        consultation_id: str,
        expires_at: datetime,
    ) -> dict[str, Any]: ...
    def verify_consent_token(
        self,
        *,
        consultation_id: str,
        doctor_id: str,
    ) -> dict[str, Any]: ...
    def close_consent_token(self, *, consultation_id: str) -> bool: ...
    def get_doctor_queue(self, doctor_id: str) -> list[dict[str, Any]]: ...
    def get_consultation(self, consultation_id: str) -> dict[str, Any] | None: ...
    def save_prescription_and_complete(
        self,
        *,
        consultation_id: str,
        doctor_id: str,
        prescription_payload: dict[str, Any],
    ) -> dict[str, Any]: ...

    # --- Deliverable 4: Pharmacy/Lab sync & stock rebalancing (ops_*) ---
    def has_idempotency_key(self, facility_id: str, idempotency_key: str) -> bool: ...
    def record_idempotency_key(
        self,
        facility_id: str,
        idempotency_key: str,
        result_snapshot: dict[str, Any],
    ) -> None: ...
    def get_idempotency_result(
        self, facility_id: str, idempotency_key: str
    ) -> dict[str, Any] | None: ...
    def update_pharmacy_inventory(
        self,
        facility_id: str,
        ward_id: str,
        inventory_on_hand: dict[str, int],
        record_date: date,
    ) -> bool: ...
    def create_transfer_request(self, payload: dict[str, Any]) -> dict[str, Any]: ...
    def list_open_transfer_requests(
        self, *, item_type: str | None = None
    ) -> list[dict[str, Any]]: ...
    def accept_transfer_atomic(
        self,
        *,
        deficit_transfer_id: str,
        surplus_transfer_id: str,
        quantity: int,
        actor_facility_id: str | None = None,
    ) -> dict[str, Any]: ...

    # --- Deliverable 5: Analytics snapshot/apply/restore for outbreak simulator ---
    def get_env_row(self, ward_id: str, record_date: date) -> dict[str, Any] | None: ...
    def get_signal_row(self, ward_id: str, record_date: date) -> dict[str, Any] | None: ...
    def get_ward_baseline_averages(self, ward_id: str, target_date: date, lookback_days: int = 14) -> dict[str, float]: ...
    def upsert_demo_env_row(self, row: dict[str, Any], batch_id: str) -> None: ...
    def upsert_demo_signal_row(self, row: dict[str, Any], batch_id: str) -> None: ...
    def save_demo_batch_snapshot(self, batch_id: str, snapshot: dict[str, Any]) -> None: ...
    def pop_demo_batch_snapshots(self, batch_id: str | None = None) -> list[dict[str, Any]]: ...
    def restore_env_row(self, ward_id: str, record_date: date, previous_row: dict[str, Any] | None) -> None: ...
    def restore_signal_row(self, ward_id: str, record_date: date, previous_row: dict[str, Any] | None) -> None: ...
    def get_forecast_summary(self, ward_id: str | None = None, disease: str | None = None) -> dict[str, Any]: ...


class MLServiceClient:
    """HTTP client calling Member 2's real `POST /ml/forecast/recalculate` endpoint."""

    def __init__(
        self,
        base_url: str | None = None,
        timeout_seconds: float | None = None,
    ) -> None:
        self.base_url = (base_url or os.getenv("ML_SERVICE_URL", "http://localhost:8001")).rstrip("/")
        self.timeout_seconds = (
            float(timeout_seconds)
            if timeout_seconds is not None
            else float(os.getenv("ML_RECALCULATE_TIMEOUT_SEC", "15.0"))
        )

    def recalculate_forecast(
        self,
        *,
        reason: str,
        ward_id: str | None = None,
        disease: str | None = None,
        batch_id: str | None = None,
    ) -> dict[str, Any]:
        url = f"{self.base_url}/ml/forecast/recalculate"
        payload: dict[str, Any] = {"reason": reason}
        if ward_id is not None:
            payload["ward_id"] = ward_id
        if disease is not None:
            payload["disease"] = disease
        if batch_id is not None:
            payload["batch_id"] = batch_id

        try:
            resp = requests.post(url, json=payload, timeout=self.timeout_seconds)
        except requests.RequestException as exc:
            raise UpstreamServiceError(
                f"Failed to reach ML service at {url}: {exc}"
            ) from exc

        if resp.status_code >= 400:
            raise UpstreamServiceError(
                f"ML service returned HTTP {resp.status_code} from {url}: {resp.text[:300]}"
            )
        try:
            return resp.json()
        except ValueError:
            return {"status": "ok", "raw_response": resp.text[:300]}


# ---------------------------------------------------------------------------
# Global provider / auth / ML client hooks wired by Member 3's FastAPI app
# ---------------------------------------------------------------------------

_provider: WorkflowBackendProvider | None = None
_ml_client: MLServiceClient | None = None
_auth_dependency_factory: Callable[..., Any] | None = None


def configure_provider(provider: WorkflowBackendProvider) -> None:
    """Bind Member 3's concrete WorkflowBackendProvider implementation."""
    global _provider
    _provider = provider


def get_provider() -> WorkflowBackendProvider:
    """Return the active provider, attempting lazy import of Member 3's adapter if present."""
    global _provider
    if _provider is not None:
        return _provider

    # Optional convention: Member 3 may expose `backend.core.workflow_adapter.get_workflow_provider()`
    try:
        from backend.core.workflow_adapter import get_workflow_provider  # type: ignore[import-not-found]

        _provider = get_workflow_provider()
        return _provider
    except ImportError as exc:
        raise RuntimeError(
            "WorkflowBackendProvider is not configured. Mount Member 3's adapter via "
            "`backend.modules.deps.configure_provider(provider)` in your FastAPI startup."
        ) from exc


def configure_ml_client(client: MLServiceClient) -> None:
    """Override the MLServiceClient (useful for DI / testing)."""
    global _ml_client
    _ml_client = client


def get_ml_client() -> MLServiceClient:
    """Return the configured MLServiceClient."""
    global _ml_client
    if _ml_client is None:
        _ml_client = MLServiceClient()
    return _ml_client


def configure_role_dependency(factory: Callable[..., Any]) -> None:
    """Bind a custom `require_role(*roles)` factory (e.g., for testing)."""
    global _auth_dependency_factory
    _auth_dependency_factory = factory


def require_role(*roles: str) -> Callable[..., Any]:
    """Delegate strictly to Member 3's `backend.core.auth.require_role(*roles)`.

    Never duplicates JWT parsing or RBAC logic inside `/backend/modules/`.
    """
    if _auth_dependency_factory is not None:
        return _auth_dependency_factory(*roles)
    try:
        from backend.core.auth import require_role as m3_require_role  # type: ignore[import-not-found]

        return m3_require_role(*roles)
    except ImportError as exc:
        raise RuntimeError(
            "Member 3 auth dependency `backend.core.auth.require_role` is unavailable. "
            "Run inside the shared repo or call `configure_role_dependency(...)` for tests."
        ) from exc


def reset_runtime_hooks() -> None:
    """Clear globally configured hooks (intended for test teardown)."""
    global _provider, _ml_client, _auth_dependency_factory
    _provider = None
    _ml_client = None
    _auth_dependency_factory = None
