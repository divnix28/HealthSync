"""FastAPI router for Deliverable 1: Hybrid Safe Symptom Triage & Surveillance Feedback."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, status

from ..contracts import (
    TriageAssessRequest,
    TriageAssessResponse,
    TriageClinicalSummary,
)
from ..deps import ValidationDomainError, get_provider
from ..geo_utils import validate_point_in_region
from .scorer import evaluate_triage

router = APIRouter(prefix="/api/v1/triage", tags=["Triage"])


@router.post(
    "/assess",
    response_model=TriageAssessResponse,
    status_code=status.HTTP_200_OK,
    summary="Assess structured symptoms safely (non-diagnostic) and emit anonymised surveillance signal",
)
def assess_triage(payload: TriageAssessRequest) -> TriageAssessResponse:
    provider = get_provider()

    # Resolve canonical ward_id dynamically against `ops_wards`
    if payload.ward_id is not None:
        ward_id = payload.ward_id.strip()
        if not provider.ward_exists(ward_id):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Unknown canonical ward_id '{ward_id}'.",
            )
    else:
        assert payload.location is not None
        try:
            bbox = provider.get_region_bbox()
            validate_point_in_region(payload.location.lat, payload.location.lng, bbox)
            ward_id = provider.resolve_ward_from_point(payload.location.lat, payload.location.lng)
        except ValidationDomainError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
        if not ward_id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Coordinates did not map to any canonical ward in ops_wards.",
            )

    evaluation = evaluate_triage(payload)
    now_utc = datetime.now(timezone.utc)
    triage_session_id = f"tri_{uuid.uuid4().hex[:16]}"

    # Hard Privacy Wall: persist personal clinical record strictly in `phi_triage_sessions`.
    phi_record = {
        "triage_session_id": triage_session_id,
        "patient_id": payload.patient_id,
        "ward_id": ward_id,
        "urgency_tier": evaluation.urgency_tier,
        "risk_score": evaluation.risk_score,
        "safety_floor_triggered": evaluation.safety_floor_triggered,
        "red_flags_triggered": evaluation.red_flags_triggered,
        "clinical_summary": evaluation.clinical_summary,
        "created_at": now_utc,
    }
    saved = provider.save_triage_session(phi_record)
    session_id = str(saved.get("triage_session_id", triage_session_id))

    # Hard Privacy Wall: pass ONLY stripped ward-level syndromic counts to Member 3's
    # `emit_anonymised_signal()`. Zero patient_id, session_id, or free-text leaves phi_*.
    record_date = payload.symptom_onset_date or now_utc.date()
    signal_emitted = False
    signal_statuses: list[str] = []
    for metric_name, count in evaluation.surveillance_signals.items():
        if count <= 0:
            continue
        res = provider.emit_anonymised_signal(
            ward_id=ward_id,
            record_date=record_date,
            metric=metric_name,
            value=int(count),
            facility_id=None,
            source="patient_triage",
        )
        metric_status = str(res.get("status", "accepted"))
        signal_statuses.append(metric_status)
        if metric_status in ("accepted", "ok"):
            signal_emitted = True

    overall_signal_status = (
        "accepted"
        if signal_statuses and all(s in ("accepted", "ok") for s in signal_statuses)
        else (signal_statuses[0] if signal_statuses else "skipped")
    )

    return TriageAssessResponse(
        triage_session_id=session_id,
        ward_id=ward_id,
        urgency_tier=evaluation.urgency_tier,  # type: ignore[arg-type]
        risk_score=evaluation.risk_score,
        safety_floor_triggered=evaluation.safety_floor_triggered,
        red_flags_triggered=evaluation.red_flags_triggered,
        patient_guidance=evaluation.patient_guidance,
        recommended_action=evaluation.recommended_action,
        disclaimer=evaluation.disclaimer,
        clinical_summary=TriageClinicalSummary(**evaluation.clinical_summary),
        signal_emitted=signal_emitted,
        signal_status=overall_signal_status,
        created_at=now_utc,
    )
