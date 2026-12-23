"""FastAPI router for Deliverable 5: Live Judge Outbreak Simulator Engine (Zero Fake Overrides)."""

from __future__ import annotations

import os
import secrets
import uuid
from datetime import date, timedelta

from fastapi import APIRouter, Depends, Header, HTTPException, status

from ..contracts import (
    DemoInjectOutbreakRequest,
    DemoInjectOutbreakResponse,
    DemoPresetsResponse,
    DemoResetRequest,
    DemoResetResponse,
)
from ..deps import (
    NotFoundError,
    UpstreamServiceError,
    ValidationDomainError,
    get_ml_client,
    get_provider,
)
from .simulator import (
    build_outbreak_surge_rows,
    load_demo_presets,
    resolve_severity_multiplier,
)

router = APIRouter(prefix="/api/v1/demo", tags=["Demo Outbreak Simulator"])


def verify_demo_key(x_demo_key: str | None = Header(default=None, alias="X-Demo-Key")) -> str:
    """Protect demo outbreak injection/reset with a constant-time checked header key."""
    expected = os.getenv("DEMO_API_KEY")
    if not expected:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Demo simulator endpoint is disabled (DEMO_API_KEY is not configured).",
        )
    if not x_demo_key or not secrets.compare_digest(x_demo_key, expected):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid or missing X-Demo-Key header.",
        )
    return x_demo_key


@router.get(
    "/presets",
    response_model=DemoPresetsResponse,
    summary="Read dynamic city-neutral demo presets from /seeds/{region}/demo_presets.json",
)
def get_demo_presets() -> DemoPresetsResponse:
    provider = get_provider()
    region_hint: str | None = None
    try:
        active = provider.get_active_region_name()
        if active and active.lower() != "unknown":
            region_hint = active
    except Exception:
        region_hint = None

    try:
        data = load_demo_presets(region_hint=region_hint)
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ValidationDomainError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

    return DemoPresetsResponse(**data)


@router.post(
    "/inject-outbreak",
    response_model=DemoInjectOutbreakResponse,
    status_code=status.HTTP_200_OK,
    summary="Inject genuine multi-day weather/AQI + syndromic surge and trigger real ML forecast recalculation",
)
def inject_outbreak(
    payload: DemoInjectOutbreakRequest,
    _demo_key: str = Depends(verify_demo_key),
) -> DemoInjectOutbreakResponse:
    provider = get_provider()
    ward_id = payload.ward_id.strip()

    if not provider.ward_exists(ward_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Unknown canonical ward_id '{ward_id}' in ops_wards.",
        )

    try:
        severity_mult = resolve_severity_multiplier(payload.severity)
    except ValidationDomainError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

    target_date = payload.target_date or (date.today() - timedelta(days=1))
    batch_id = f"demo_{uuid.uuid4().hex[:12]}"

    # Capture BEFORE forecast summary organically from ML output/DB state
    before_summary = provider.get_forecast_summary(ward_id=ward_id, disease=payload.disease)

    # Snapshot pre-existing rows for exact clean rollback on /demo/reset
    baseline = provider.get_ward_baseline_averages(ward_id=ward_id, target_date=target_date, lookback_days=14)
    candidate_dates = [target_date + timedelta(days=off) for off in range(-10, 1)]
    prev_env_by_date: dict[date, dict | None] = {}
    prev_sig_by_date: dict[date, dict | None] = {}
    existing_env: dict[date, dict] = {}
    existing_sig: dict[date, dict] = {}

    for dt in candidate_dates:
        erow = provider.get_env_row(ward_id, dt)
        srow = provider.get_signal_row(ward_id, dt)
        if erow is not None:
            existing_env[dt] = erow
        if srow is not None:
            existing_sig[dt] = srow
        prev_env_by_date[dt] = dict(erow) if erow is not None else None
        prev_sig_by_date[dt] = dict(srow) if srow is not None else None

    env_rows, sig_rows, touched_dates = build_outbreak_surge_rows(
        ward_id=ward_id,
        disease=payload.disease,
        severity_multiplier=severity_mult,
        target_date=target_date,
        batch_id=batch_id,
        existing_env_by_date=existing_env,
        existing_sig_by_date=existing_sig,
        baseline=baseline,
    )

    # Save snapshot before mutating analytics_* so /demo/reset always restores exact baseline
    snapshot = {
        "batch_id": batch_id,
        "ward_id": ward_id,
        "disease": payload.disease,
        "env_previous": {
            row["record_date"].isoformat(): prev_env_by_date.get(row["record_date"])
            for row in env_rows
        },
        "sig_previous": {
            row["record_date"].isoformat(): prev_sig_by_date.get(row["record_date"])
            for row in sig_rows
        },
    }
    provider.save_demo_batch_snapshot(batch_id, snapshot)

    for row in env_rows:
        provider.upsert_demo_env_row(row, batch_id=batch_id)
    for row in sig_rows:
        provider.upsert_demo_signal_row(row, batch_id=batch_id)

    # Trigger Member 2's REAL ML forecasting endpoint (never fake risk flags!)
    ml_client = get_ml_client()
    try:
        ml_result = ml_client.recalculate_forecast(
            reason="demo_outbreak_injection",
            ward_id=ward_id,
            disease=payload.disease,
            batch_id=batch_id,
        )
        ml_status = str(ml_result.get("status", "ok"))
    except UpstreamServiceError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Outbreak signals written (batch_id={batch_id}), but ML recalculation failed: {exc}",
        ) from exc

    after_summary = provider.get_forecast_summary(ward_id=ward_id, disease=payload.disease)

    return DemoInjectOutbreakResponse(
        batch_id=batch_id,
        ward_id=ward_id,
        disease=payload.disease,
        severity_multiplier=severity_mult,
        injected_date_range=[touched_dates[0].isoformat(), touched_dates[-1].isoformat()],
        env_rows_modified=len(env_rows),
        signal_rows_modified=len(sig_rows),
        ml_recalculate_status=ml_status,
        before_summary=before_summary,
        after_summary=after_summary,
    )


@router.post(
    "/reset",
    response_model=DemoResetResponse,
    status_code=status.HTTP_200_OK,
    summary="Remove tagged demo-injected analytics rows and recalculate baseline ML forecast",
)
def reset_demo_state(
    payload: DemoResetRequest | None = None,
    _demo_key: str = Depends(verify_demo_key),
) -> DemoResetResponse:
    provider = get_provider()
    batch_id = payload.batch_id if payload else None
    snapshots = provider.pop_demo_batch_snapshots(batch_id=batch_id)

    # Roll back in reverse chronological order so stacked injections restore exact original state
    restored_batches: list[str] = []
    env_restored = 0
    sig_restored = 0

    for snap in reversed(snapshots):
        restored_batches.append(str(snap["batch_id"]))
        ward_id = str(snap["ward_id"])
        for dt_str, prev_row in (snap.get("env_previous") or {}).items():
            provider.restore_env_row(ward_id, date.fromisoformat(dt_str), prev_row)
            env_restored += 1
        for dt_str, prev_row in (snap.get("sig_previous") or {}).items():
            provider.restore_signal_row(ward_id, date.fromisoformat(dt_str), prev_row)
            sig_restored += 1

    ml_client = get_ml_client()
    try:
        ml_result = ml_client.recalculate_forecast(
            reason="demo_reset",
            batch_id=batch_id,
        )
        ml_status = str(ml_result.get("status", "ok"))
    except UpstreamServiceError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Demo analytics rows restored, but ML recalculation failed: {exc}",
        ) from exc

    after_reset_summary = provider.get_forecast_summary()

    return DemoResetResponse(
        restored_batches=restored_batches,
        env_rows_restored=env_restored,
        signal_rows_restored=sig_restored,
        ml_recalculate_status=ml_status,
        after_reset_summary=after_reset_summary,
    )
