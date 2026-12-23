"""FastAPI router for Deliverable 2: Road-Time Bed-Aware Hospital Routing & Capacity APIs."""

from __future__ import annotations

import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status

from ..contracts import (
    ActiveReservationItem,
    CapacityBucket,
    Coordinates,
    HospitalCapacityPatchRequest,
    HospitalCapacityResponse,
    HospitalRoutingResponse,
    NeedType,
    RankedHospitalItem,
    ReserveBedRequest,
    ReserveBedResponse,
)
from ..deps import (
    AuthenticatedUser,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    ValidationDomainError,
    get_provider,
    require_role,
)
from ..geo_utils import DEFAULT_OSRM_DEADLINE_SECONDS, validate_point_in_region
from .service import rank_hospitals, validate_capacity_patch

router = APIRouter(prefix="/api/v1", tags=["Routing & Capacity"])


@router.get(
    "/routing/hospitals",
    response_model=HospitalRoutingResponse,
    summary="Rank hospitals with free requested capacity by real road ETA (2s OSRM cap + fallback)",
)
def route_hospitals(
    lat: float = Query(..., ge=-90.0, le=90.0, description="Origin latitude"),
    lng: float = Query(..., ge=-180.0, le=180.0, description="Origin longitude"),
    need: NeedType = Query(..., description="Requested resource: icu, general, or oxygen"),
) -> HospitalRoutingResponse:
    provider = get_provider()
    try:
        bbox = provider.get_region_bbox()
        validate_point_in_region(lat, lng, bbox)
    except ValidationDomainError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

    hospitals = provider.list_hospitals_with_capacity(need)
    cached_matrix = provider.get_road_distance_matrix()
    origin_ward: str | None = None
    try:
        origin_ward = provider.resolve_ward_from_point(lat, lng)
    except Exception:
        origin_ward = None

    enable_osrm = os.getenv("OSRM_ENABLED", "true").lower() not in ("0", "false", "no")
    ranked, osrm_degraded = rank_hospitals(
        origin_lat=lat,
        origin_lng=lng,
        need=need,
        hospitals=hospitals,
        cached_matrix=cached_matrix,
        origin_key=origin_ward,
        hard_deadline_sec=DEFAULT_OSRM_DEADLINE_SECONDS,
        enable_osrm=enable_osrm,
    )

    strategy = (
        "osrm_live_road_time"
        if not osrm_degraded
        else ("cached_matrix_or_haversine_fallback" if cached_matrix else "haversine_1.35_fallback")
    )

    return HospitalRoutingResponse(
        origin=Coordinates(lat=lat, lng=lng),
        need=need,
        osrm_degraded=osrm_degraded,
        routing_strategy=strategy,
        evaluated_count=len(hospitals),
        hospitals=[RankedHospitalItem(**item) for item in ranked],
    )


@router.post(
    "/routing/reserve-bed",
    response_model=ReserveBedResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Atomically place a 15-minute hold on a general/ICU bed or oxygen kit",
)
def reserve_bed(payload: ReserveBedRequest) -> ReserveBedResponse:
    provider = get_provider()
    try:
        result = provider.reserve_bed_atomic(
            hospital_id=payload.hospital_id,
            need=payload.need,
            hold_minutes=payload.hold_minutes,
            patient_ref=payload.patient_ref,
            triage_session_id=payload.triage_session_id,
        )
    except ConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    if not result:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"No remaining '{payload.need}' capacity available at hospital '{payload.hospital_id}'.",
        )

    return ReserveBedResponse(
        reservation_id=str(result["reservation_id"]),
        hospital_id=str(result.get("hospital_id", payload.hospital_id)),
        need=result.get("need", payload.need),
        status=str(result.get("status", "held")),
        hold_minutes=int(result.get("hold_minutes", payload.hold_minutes)),
        expires_at=result["expires_at"],
        remaining_available=int(result.get("remaining_available", 0)),
    )


def _format_capacity_response(cap: dict) -> HospitalCapacityResponse:
    return HospitalCapacityResponse(
        hospital_id=str(cap["hospital_id"]),
        hospital_name=str(cap.get("hospital_name", cap["hospital_id"])),
        ward_id=str(cap["ward_id"]),
        general=CapacityBucket(**cap["general"]),
        icu=CapacityBucket(**cap["icu"]),
        oxygen=CapacityBucket(**cap["oxygen"]),
        active_reservations=[ActiveReservationItem(**r) for r in cap.get("active_reservations", [])],
        updated_at=cap.get("updated_at", datetime.now(timezone.utc)),
    )


@router.get(
    "/hospitals/my-capacity",
    response_model=HospitalCapacityResponse,
    summary="Read live beds, oxygen, and active 15-min holds for the authenticated doctor's hospital",
)
def get_my_hospital_capacity(
    user: AuthenticatedUser = Depends(require_role("hospital_doctor")),
) -> HospitalCapacityResponse:
    if not user.hospital_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Authenticated user is not bound to a hospital.",
        )
    provider = get_provider()
    try:
        cap = provider.get_hospital_capacity(user.hospital_id)
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return _format_capacity_response(cap)


@router.patch(
    "/hospitals/my-capacity",
    response_model=HospitalCapacityResponse,
    summary="Update live capacity for the authenticated doctor's own hospital",
)
def patch_my_hospital_capacity(
    payload: HospitalCapacityPatchRequest,
    user: AuthenticatedUser = Depends(require_role("hospital_doctor")),
) -> HospitalCapacityResponse:
    if not user.hospital_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Authenticated user is not bound to a hospital.",
        )
    provider = get_provider()
    try:
        current = provider.get_hospital_capacity(user.hospital_id)
        updates = validate_capacity_patch(current, payload.model_dump(exclude_none=True))
        if not updates:
            return _format_capacity_response(current)
        updated = provider.update_hospital_capacity(user.hospital_id, updates)
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except (ValidationDomainError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    except ForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    return _format_capacity_response(updated)
