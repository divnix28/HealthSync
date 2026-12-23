"""FastAPI router for Deliverable 3: Cross-Hospital Doctor Network & Tele-Consultations."""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status

from ..contracts import (
    AvailableDoctorsResponse,
    BookConsultationRequest,
    BookConsultationResponse,
    CompleteConsultationRequest,
    CompleteConsultationResponse,
    DoctorAvailabilityItem,
    DoctorQueueItem,
    DoctorQueueResponse,
)
from ..deps import (
    AuthenticatedUser,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    get_provider,
    require_role,
)
from .service import compute_consent_expiry, generate_jitsi_room_url

router = APIRouter(prefix="/api/v1", tags=["Doctors & Consultations"])


@router.get(
    "/doctors/available",
    response_model=AvailableDoctorsResponse,
    summary="List available doctors across all participating hospitals ordered by earliest slot",
)
def list_available_doctors(
    specialty: str | None = Query(default=None, min_length=1, max_length=100),
    language: str | None = Query(default=None, min_length=2, max_length=40),
    earliest_before: datetime | None = Query(default=None),
) -> AvailableDoctorsResponse:
    provider = get_provider()
    rows = provider.list_available_doctors(
        specialty=specialty.strip() if specialty else None,
        language=language.strip() if language else None,
        earliest_before=earliest_before,
    )

    # Sort deterministically by earliest open slot ascending (null slots pushed last)
    def _sort_key(doc: dict) -> tuple[int, str]:
        slot_start = doc.get("earliest_slot_start")
        if slot_start is None:
            return (1, "")
        if isinstance(slot_start, datetime):
            if slot_start.tzinfo is None:
                slot_start = slot_start.replace(tzinfo=timezone.utc)
            return (0, slot_start.isoformat())
        return (0, str(slot_start))

    ordered = sorted(rows, key=_sort_key)
    items = [
        DoctorAvailabilityItem(
            doctor_id=str(d["doctor_id"]),
            name=str(d["name"]),
            specialty=str(d["specialty"]),
            languages=[str(lang) for lang in d.get("languages", [])],
            hospital_id=str(d["hospital_id"]),
            hospital_name=str(d.get("hospital_name", d["hospital_id"])),
            ward_id=str(d["ward_id"]),
            earliest_slot_id=str(d["earliest_slot_id"]) if d.get("earliest_slot_id") else None,
            earliest_slot_start=d.get("earliest_slot_start"),
            earliest_slot_end=d.get("earliest_slot_end"),
            available_slot_count=int(d.get("available_slot_count", 0)),
        )
        for d in ordered
    ]
    return AvailableDoctorsResponse(count=len(items), doctors=items)


@router.post(
    "/consultations/book",
    response_model=BookConsultationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Atomically book a cross-hospital tele-consultation with Jitsi room and scoped consent token",
)
def book_consultation(
    payload: BookConsultationRequest,
    user: AuthenticatedUser = Depends(require_role("patient", "hospital_doctor", "admin")),
) -> BookConsultationResponse:
    provider = get_provider()
    patient_id = user.patient_id or payload.patient_id or user.user_id
    if not patient_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Unable to resolve patient identity for consultation booking.",
        )

    # If a triage summary is attached, verify it exists and belongs to this patient
    triage_session_id = payload.triage_session_id
    triage_summary_attached = False
    if triage_session_id:
        session_doc = provider.get_triage_session(triage_session_id)
        if session_doc is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Triage session '{triage_session_id}' not found.",
            )
        owner = session_doc.get("patient_id")
        if owner and user.role == "patient" and str(owner) != str(patient_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot attach another patient's triage session.",
            )
        triage_summary_attached = True

    jitsi_url = generate_jitsi_room_url("teleconsult")

    try:
        booking = provider.book_doctor_slot_atomic(
            doctor_id=payload.doctor_id,
            slot_id=payload.slot_id,
            patient_id=patient_id,
            triage_session_id=triage_session_id,
            reason_for_visit=payload.reason_for_visit,
            jitsi_room_url=jitsi_url,
        )
    except ConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    consultation_id = str(booking["consultation_id"])
    slot_end: datetime = booking["slot_end"]
    consent_expires_at = compute_consent_expiry(slot_end)

    consent = provider.issue_consent_token(
        patient_id=patient_id,
        doctor_id=payload.doctor_id,
        consultation_id=consultation_id,
        expires_at=consent_expires_at,
    )

    return BookConsultationResponse(
        consultation_id=consultation_id,
        doctor_id=str(booking.get("doctor_id", payload.doctor_id)),
        hospital_id=str(booking["hospital_id"]),
        slot_id=str(booking.get("slot_id", payload.slot_id)),
        slot_start=booking["slot_start"],
        slot_end=slot_end,
        jitsi_room_url=str(booking.get("jitsi_room_url", jitsi_url)),
        consent_token_id=str(consent["consent_token_id"]),
        consent_expires_at=consent.get("expires_at", consent_expires_at),
        triage_summary_attached=triage_summary_attached,
        status=str(booking.get("status", "scheduled")),
    )


@router.get(
    "/doctor/queue",
    response_model=DoctorQueueResponse,
    summary="Get authenticated doctor's cross-hospital consultation queue with consent-gated PHI summaries",
)
def get_doctor_queue(
    user: AuthenticatedUser = Depends(require_role("hospital_doctor")),
) -> DoctorQueueResponse:
    doctor_id = user.doctor_id or user.user_id
    if not doctor_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Authenticated user is not bound to a doctor profile.",
        )

    provider = get_provider()
    rows = provider.get_doctor_queue(doctor_id)
    queue_items: list[DoctorQueueItem] = []

    for row in rows:
        cid = str(row["consultation_id"])
        # Strictly enforce active consent token verification before surfacing PHI triage summary
        consent_state = provider.verify_consent_token(
            consultation_id=cid,
            doctor_id=doctor_id,
        )
        consent_active = bool(consent_state.get("active", False))
        consent_expires_at = consent_state.get("expires_at")

        triage_summary: dict | None = None
        if consent_active:
            if row.get("triage_summary") is not None:
                triage_summary = row["triage_summary"]
            elif row.get("triage_session_id"):
                session_doc = provider.get_triage_session(str(row["triage_session_id"]))
                if session_doc:
                    triage_summary = session_doc.get("clinical_summary")

        queue_items.append(
            DoctorQueueItem(
                consultation_id=cid,
                patient_ref=str(row.get("patient_ref") or row.get("patient_id") or "anonymous"),
                hospital_id=str(row["hospital_id"]),
                slot_start=row["slot_start"],
                slot_end=row["slot_end"],
                status=str(row.get("status", "scheduled")),
                jitsi_room_url=str(row["jitsi_room_url"]),
                consent_active=consent_active,
                consent_expires_at=consent_expires_at,
                triage_summary=triage_summary,
            )
        )

    return DoctorQueueResponse(
        doctor_id=doctor_id,
        count=len(queue_items),
        queue=queue_items,
    )


@router.post(
    "/consultations/{consultation_id}/complete",
    response_model=CompleteConsultationResponse,
    summary="Save structured prescription into phi_prescriptions and close the temporary consent window",
)
def complete_consultation(
    consultation_id: str,
    payload: CompleteConsultationRequest,
    user: AuthenticatedUser = Depends(require_role("hospital_doctor")),
) -> CompleteConsultationResponse:
    doctor_id = user.doctor_id or user.user_id
    provider = get_provider()

    existing = provider.get_consultation(consultation_id)
    if existing is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Consultation '{consultation_id}' not found.",
        )
    if str(existing.get("doctor_id")) != str(doctor_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the assigned doctor may complete this consultation.",
        )
    if str(existing.get("status")) == "completed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Consultation '{consultation_id}' is already completed.",
        )

    completed_at = datetime.now(timezone.utc)
    prescription_payload = {
        "clinical_notes": payload.clinical_notes,
        "assessment_summary": payload.assessment_summary,
        "prescriptions": [item.model_dump() for item in payload.prescriptions],
        "follow_up_days": payload.follow_up_days,
        "referral_needed": payload.referral_needed,
        "completed_at": completed_at,
    }

    try:
        result = provider.save_prescription_and_complete(
            consultation_id=consultation_id,
            doctor_id=doctor_id,
            prescription_payload=prescription_payload,
        )
    except ForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    # Automatically revoke/close the consultation-scoped consent token
    consent_closed = bool(provider.close_consent_token(consultation_id=consultation_id))

    return CompleteConsultationResponse(
        consultation_id=consultation_id,
        prescription_id=str(result["prescription_id"]),
        status=str(result.get("status", "completed")),
        consent_closed=consent_closed,
        completed_at=result.get("completed_at", completed_at),
    )
