"""FastAPI router for Deliverable 4: Offline-Ready Pharmacy/Lab Sync & Stock Rebalancing."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Union

from fastapi import APIRouter, Depends, HTTPException, Query, status

from ..contracts import (
    LAB_SIGNAL_METRICS,
    PHARMACY_OTC_METRICS,
    PharmacyDailyLogBatchRequest,
    PharmacyDailyLogEntry,
    PharmacyDailyLogResponse,
    PharmacyDailyLogResultItem,
    SignalQuarantineDetail,
    SupplyType,
    TransferAcceptRequest,
    TransferAcceptResponse,
    TransferMatchesResponse,
    TransferMatchItem,
    TransferRequestCreate,
    TransferRequestResponse,
)
from ..deps import (
    AuthenticatedUser,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    get_provider,
    require_role,
)
from ..geo_utils import DEFAULT_OSRM_DEADLINE_SECONDS
from .rebalancing import match_stock_transfers

router = APIRouter(prefix="/api/v1", tags=["Pharmacy, Labs & Stock Rebalancing"])

_TRACKED_METRICS: tuple[str, ...] = PHARMACY_OTC_METRICS + LAB_SIGNAL_METRICS


def _is_quarantined_result(result: dict) -> bool:
    return bool(result.get("is_outlier", False)) or str(result.get("status", "")).lower() == "quarantined"


@router.post(
    "/pharmacy/daily-log",
    response_model=PharmacyDailyLogResponse,
    status_code=status.HTTP_200_OK,
    summary="Offline-ready single or batch idempotent pharmacy/lab daily log sync with anomaly quarantine",
)
def submit_pharmacy_daily_log(
    payload: Union[PharmacyDailyLogBatchRequest, PharmacyDailyLogEntry],
    user: AuthenticatedUser = Depends(require_role("pharmacy_lab")),
) -> PharmacyDailyLogResponse:
    if not user.ward_id or not (user.facility_id or user.user_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Pharmacy/lab profile must have a verified facility_id and ward_id.",
        )

    facility_id = str(user.facility_id or user.user_id)
    verified_ward_id = str(user.ward_id)
    provider = get_provider()

    if not provider.ward_exists(verified_ward_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Authenticated facility ward_id '{verified_ward_id}' does not exist in ops_wards.",
        )

    entries = payload.entries if isinstance(payload, PharmacyDailyLogBatchRequest) else [payload]

    results: list[PharmacyDailyLogResultItem] = []
    accepted_count = 0
    duplicate_count = 0
    quarantined_count = 0

    for entry in entries:
        # Never allow a pharmacy/lab to spoof another ward's surveillance counts
        if entry.ward_id is not None and entry.ward_id.strip() != verified_ward_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=(
                    f"Entry ward_id '{entry.ward_id}' does not match verified "
                    f"facility ward_id '{verified_ward_id}'."
                ),
            )

        if provider.has_idempotency_key(facility_id, entry.idempotency_key):
            duplicate_count += 1
            results.append(
                PharmacyDailyLogResultItem(
                    idempotency_key=entry.idempotency_key,
                    record_date=entry.record_date,
                    ward_id=verified_ward_id,
                    status="duplicate_skipped",
                    inventory_updated=False,
                    reason="Duplicate idempotency_key already synced; skipped safely.",
                )
            )
            continue

        inventory_updated = False
        if entry.inventory_on_hand:
            inventory_updated = bool(
                provider.update_pharmacy_inventory(
                    facility_id=facility_id,
                    ward_id=verified_ward_id,
                    inventory_on_hand=entry.inventory_on_hand,
                    record_date=entry.record_date,
                )
            )

        signal_results: list[SignalQuarantineDetail] = []
        quarantined_metrics: list[SignalQuarantineDetail] = []
        submitted_any = False

        for metric in _TRACKED_METRICS:
            value = int(getattr(entry, metric, 0))
            if value == 0:
                continue
            submitted_any = True
            emit_res = provider.emit_anonymised_signal(
                ward_id=verified_ward_id,
                record_date=entry.record_date,
                metric=metric,
                value=value,
                facility_id=facility_id,
                source="pharmacy_lab_log",
            )
            is_quarantined = _is_quarantined_result(emit_res)
            detail = SignalQuarantineDetail(
                metric=metric,
                value=value,
                status="quarantined" if is_quarantined else "accepted",
                reason=str(emit_res.get("reason")) if emit_res.get("reason") else None,
                modified_z_score=emit_res.get("modified_z_score"),
                baseline_median=emit_res.get("baseline_median"),
            )
            signal_results.append(detail)
            if is_quarantined:
                quarantined_metrics.append(detail)

        if quarantined_metrics and len(quarantined_metrics) == len(signal_results):
            entry_status = "quarantined"
            reason = "; ".join(q.reason or f"{q.metric} flagged as anomaly" for q in quarantined_metrics)
            quarantined_count += 1
        elif quarantined_metrics:
            entry_status = "partial_quarantine"
            reason = "; ".join(q.reason or f"{q.metric} flagged as anomaly" for q in quarantined_metrics)
            quarantined_count += 1
        else:
            entry_status = "accepted"
            reason = None if submitted_any or inventory_updated else "No non-zero counts submitted."
            accepted_count += 1

        item_result = PharmacyDailyLogResultItem(
            idempotency_key=entry.idempotency_key,
            record_date=entry.record_date,
            ward_id=verified_ward_id,
            status=entry_status,  # type: ignore[arg-type]
            inventory_updated=inventory_updated,
            quarantined_metrics=quarantined_metrics,
            signal_results=signal_results,
            reason=reason,
        )
        provider.record_idempotency_key(
            facility_id=facility_id,
            idempotency_key=entry.idempotency_key,
            result_snapshot=item_result.model_dump(mode="json"),
        )
        results.append(item_result)

    return PharmacyDailyLogResponse(
        facility_id=facility_id,
        ward_id=verified_ward_id,
        processed_count=len(results),
        accepted_count=accepted_count,
        duplicate_count=duplicate_count,
        quarantined_count=quarantined_count,
        results=results,
    )


@router.post(
    "/transfers/request",
    response_model=TransferRequestResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Log a forecasted/live supply shortage or declare opted-in surplus buffer stock",
)
def create_transfer_request(
    payload: TransferRequestCreate,
    user: AuthenticatedUser = Depends(require_role("hospital_doctor", "pharmacy_lab")),
) -> TransferRequestResponse:
    facility_id = user.hospital_id or user.facility_id or user.user_id
    ward_id = user.ward_id
    if not facility_id or not ward_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Authenticated facility user must have verified facility_id/hospital_id and ward_id.",
        )

    facility_type = user.facility_type or ("hospital" if user.role == "hospital_doctor" else "pharmacy")
    provider = get_provider()
    record = provider.create_transfer_request(
        {
            "facility_id": str(facility_id),
            "facility_type": facility_type,
            "ward_id": str(ward_id),
            "request_type": payload.request_type,
            "item_type": payload.item_type,
            "quantity": payload.quantity,
            "days_of_cover_remaining": payload.days_of_cover_remaining,
            "daily_burn_rate": payload.daily_burn_rate,
            "opt_in_buffer_sharing": payload.opt_in_buffer_sharing,
            "notes": payload.notes,
            "status": "open",
            "created_at": datetime.now(timezone.utc),
        }
    )

    return TransferRequestResponse(
        transfer_id=str(record["transfer_id"]),
        facility_id=str(record.get("facility_id", facility_id)),
        facility_type=str(record.get("facility_type", facility_type)),
        ward_id=str(record.get("ward_id", ward_id)),
        request_type=record.get("request_type", payload.request_type),
        item_type=record.get("item_type", payload.item_type),
        quantity=int(record.get("quantity", payload.quantity)),
        days_of_cover_remaining=float(record.get("days_of_cover_remaining", payload.days_of_cover_remaining)),
        status=str(record.get("status", "open")),
        created_at=record.get("created_at", datetime.now(timezone.utc)),
    )


@router.get(
    "/transfers/matches",
    response_model=TransferMatchesResponse,
    summary="Compute nearest-surplus / min-cost stock rebalancing matches weighted by road distance and days-of-cover",
)
def get_transfer_matches(
    item_type: SupplyType | None = Query(default=None),
    user: AuthenticatedUser = Depends(require_role("hospital_doctor", "pharmacy_lab", "health_authority", "admin")),
) -> TransferMatchesResponse:
    _ = user  # RBAC enforced by dependency
    provider = get_provider()
    open_requests = provider.list_open_transfer_requests(item_type=item_type)
    cached_matrix = provider.get_road_distance_matrix()
    enable_osrm = os.getenv("OSRM_ENABLED", "true").lower() not in ("0", "false", "no")

    matches, unmatched_ids = match_stock_transfers(
        open_requests,
        item_type_filter=item_type,
        cached_matrix=cached_matrix,
        hard_deadline_sec=DEFAULT_OSRM_DEADLINE_SECONDS,
        enable_osrm=enable_osrm,
    )

    return TransferMatchesResponse(
        item_type=item_type,
        match_count=len(matches),
        matches=[TransferMatchItem(**m) for m in matches],
        unmatched_deficit_ids=unmatched_ids,
    )


@router.post(
    "/transfers/{transfer_id}/accept",
    response_model=TransferAcceptResponse,
    summary="Atomically confirm an inter-facility stock transfer and update both facilities' stock records",
)
def accept_transfer(
    transfer_id: str,
    payload: TransferAcceptRequest,
    user: AuthenticatedUser = Depends(require_role("hospital_doctor", "pharmacy_lab")),
) -> TransferAcceptResponse:
    actor_facility_id = user.hospital_id or user.facility_id or user.user_id
    provider = get_provider()
    try:
        result = provider.accept_transfer_atomic(
            deficit_transfer_id=transfer_id,
            surplus_transfer_id=payload.surplus_transfer_id,
            quantity=payload.quantity,
            actor_facility_id=actor_facility_id,
        )
    except ConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    return TransferAcceptResponse(
        transfer_id=str(result.get("transfer_id", transfer_id)),
        surplus_transfer_id=str(result.get("surplus_transfer_id", payload.surplus_transfer_id)),
        item_type=result["item_type"],
        quantity_transferred=int(result["quantity_transferred"]),
        from_facility_id=str(result["from_facility_id"]),
        to_facility_id=str(result["to_facility_id"]),
        status=str(result.get("status", "confirmed")),
        confirmed_at=result.get("confirmed_at", datetime.now(timezone.utc)),
    )
