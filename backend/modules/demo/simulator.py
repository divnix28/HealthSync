"""Organic multi-day outbreak signal generator & preset loader.

Aligns strictly with Member 1's epidemiological lag structure (`generate_synthetic_data.py`),
`db_loader.py` column schemas, and Indian CPCB NAQI breakpoints (`weather_aqi_ingest.py`)
so Member 2's trained ML model organically elevates ward risk and triggers real
neighboring-ward spillover on `POST /ml/forecast/recalculate`.

Zero fake overrides and zero hardcoded city/ward presets.
"""

from __future__ import annotations

import json
import math
import os
import re
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from ..contracts import DEMO_SEVERITY_LEVELS
from ..deps import NotFoundError, ValidationDomainError

# Indian CPCB National AQI breakpoints (mirrors Member 1 weather_aqi_ingest.py)
_PM25_BREAKPOINTS: tuple[tuple[float, float, float, float], ...] = (
    (0.0, 30.0, 0.0, 50.0),
    (30.0, 60.0, 51.0, 100.0),
    (60.0, 90.0, 101.0, 200.0),
    (90.0, 120.0, 201.0, 300.0),
    (120.0, 250.0, 301.0, 400.0),
    (250.0, 500.0, 401.0, 500.0),
)
_PM10_BREAKPOINTS: tuple[tuple[float, float, float, float], ...] = (
    (0.0, 50.0, 0.0, 50.0),
    (50.0, 100.0, 51.0, 100.0),
    (100.0, 250.0, 101.0, 200.0),
    (250.0, 350.0, 201.0, 300.0),
    (350.0, 430.0, 301.0, 400.0),
    (430.0, 600.0, 401.0, 500.0),
)

_SAFE_REGION_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def _sub_index(conc: float, table: tuple[tuple[float, float, float, float], ...]) -> float:
    val = max(0.0, float(conc))
    for c_lo, c_hi, i_lo, i_hi in table:
        if val <= c_hi:
            return i_lo + ((i_hi - i_lo) / (c_hi - c_lo)) * (val - c_lo)
    return 500.0


def compute_cpcb_aqi(pm25: float, pm10: float) -> float:
    """Compute Indian CPCB-compliant NAQI (0–500) from PM2.5 and PM10."""
    return round(max(_sub_index(pm25, _PM25_BREAKPOINTS), _sub_index(pm10, _PM10_BREAKPOINTS)), 1)


def resolve_severity_multiplier(severity: str | float) -> float:
    """Convert named severity ('moderate'|'high'|'severe') or float into bounded multiplier."""
    if isinstance(severity, (int, float)) and not isinstance(severity, bool):
        mult = float(severity)
        if not (0.25 <= mult <= 4.0) or not math.isfinite(mult):
            raise ValidationDomainError("Numeric severity multiplier must be finite and in [0.25, 4.0].")
        return round(mult, 3)

    key = str(severity).strip().lower()
    if key not in DEMO_SEVERITY_LEVELS:
        raise ValidationDomainError(
            f"Unsupported severity '{severity}'. Use one of {tuple(DEMO_SEVERITY_LEVELS.keys())} or a number in [0.25, 4.0]."
        )
    return DEMO_SEVERITY_LEVELS[key]


def resolve_repo_root(explicit_root: Path | None = None) -> Path:
    """Resolve repository root containing `/seeds/`."""
    if explicit_root is not None:
        return explicit_root
    env_root = os.getenv("HEALTHSYNC_REPO_ROOT")
    if env_root:
        return Path(env_root)
    # Default: backend/modules/demo/simulator.py -> parents[3] is repo root
    return Path(__file__).resolve().parents[3]


def resolve_active_region(repo_root: Path, region_hint: str | None = None) -> str:
    """Determine active region slug without hardcoding any city name."""
    raw = (
        region_hint
        or os.getenv("HEALTHSYNC_REGION")
        or os.getenv("ACTIVE_REGION")
        or os.getenv("REGION")
    )
    if raw:
        candidate = raw.strip().lower()
        if not _SAFE_REGION_RE.match(candidate):
            raise ValidationDomainError(f"Invalid region identifier '{raw}'.")
        return candidate

    seeds_dir = repo_root / "seeds"
    if seeds_dir.is_dir():
        for child in sorted(seeds_dir.iterdir()):
            if child.is_dir() and _SAFE_REGION_RE.match(child.name) and (child / "demo_presets.json").is_file():
                return child.name

    raise NotFoundError(
        "No active region configured (set HEALTHSYNC_REGION) and no seeds/{region}/demo_presets.json found."
    )


def load_demo_presets(
    *,
    region_hint: str | None = None,
    repo_root: Path | None = None,
) -> dict[str, Any]:
    """Load city-neutral judge demo presets strictly from `/seeds/{region}/demo_presets.json`."""
    root = resolve_repo_root(repo_root)
    region = resolve_active_region(root, region_hint=region_hint)
    seeds_root = (root / "seeds").resolve()
    presets_path = (seeds_root / region / "demo_presets.json").resolve()

    # Path-traversal guard
    if seeds_root not in presets_path.parents:
        raise ValidationDomainError("Invalid region path.")
    if not presets_path.is_file():
        raise NotFoundError(f"Demo presets file not found: seeds/{region}/demo_presets.json")

    with presets_path.open("r", encoding="utf-8") as fh:
        payload = json.load(fh)

    if isinstance(payload, list):
        presets = payload
    elif isinstance(payload, dict) and isinstance(payload.get("presets"), list):
        presets = payload["presets"]
    else:
        raise ValidationDomainError(
            f"seeds/{region}/demo_presets.json must be a JSON array or object with a 'presets' list."
        )

    return {
        "region": region,
        "source_file": f"/seeds/{region}/demo_presets.json",
        "presets": presets,
    }


def _default_env_row(ward_id: str, rec_date: date, baseline: dict[str, float]) -> dict[str, Any]:
    temp_mean = float(baseline.get("temp_mean_c", 27.0))
    return {
        "ward_id": ward_id,
        "record_date": rec_date,
        "rainfall_mm": float(baseline.get("rainfall_mm", 2.0)),
        "temp_mean_c": temp_mean,
        "temp_min_c": float(baseline.get("temp_min_c", temp_mean - 5.0)),
        "temp_max_c": float(baseline.get("temp_max_c", temp_mean + 5.0)),
        "humidity_pct": float(baseline.get("humidity_pct", 58.0)),
        "aqi": float(baseline.get("aqi", 85.0)),
        "pm25": float(baseline.get("pm25", 42.0)),
        "pm10": float(baseline.get("pm10", 78.0)),
        "anchor_id": None,
        "source": "baseline",
    }


def _default_signal_row(ward_id: str, rec_date: date, baseline: dict[str, float]) -> dict[str, Any]:
    triage_d = int(round(baseline.get("triage_dengue", 2.0)))
    triage_r = int(round(baseline.get("triage_respiratory", 3.0)))
    triage_w = int(round(baseline.get("triage_waterborne", 2.0)))
    hosp_d = int(round(baseline.get("hospital_admissions_dengue", 0.0)))
    hosp_r = int(round(baseline.get("hospital_admissions_respiratory", 0.0)))
    hosp_w = int(round(baseline.get("hospital_admissions_waterborne", 0.0)))
    return {
        "ward_id": ward_id,
        "record_date": rec_date,
        "triage_dengue": triage_d,
        "triage_respiratory": triage_r,
        "triage_waterborne": triage_w,
        "triage_total": triage_d + triage_r + triage_w,
        "otc_paracetamol": int(round(baseline.get("otc_paracetamol", 22.0))),
        "otc_ors": int(round(baseline.get("otc_ors", 9.0))),
        "otc_inhalers": int(round(baseline.get("otc_inhalers", 6.0))),
        "otc_antibiotics": int(round(baseline.get("otc_antibiotics", 8.0))),
        "lab_tests_total": int(round(baseline.get("lab_tests_total", 10.0))),
        "lab_positive_dengue": int(round(baseline.get("lab_positive_dengue", 1.0))),
        "lab_positive_respiratory": int(round(baseline.get("lab_positive_respiratory", 1.0))),
        "lab_positive_waterborne": int(round(baseline.get("lab_positive_waterborne", 1.0))),
        "hospital_admissions_dengue": hosp_d,
        "hospital_admissions_respiratory": hosp_r,
        "hospital_admissions_waterborne": hosp_w,
        "hospital_admissions_total": hosp_d + hosp_r + hosp_w,
        "cases_dengue": int(round(baseline.get("cases_dengue", 2.0))),
        "cases_respiratory": int(round(baseline.get("cases_respiratory", 3.0))),
        "cases_waterborne": int(round(baseline.get("cases_waterborne", 2.0))),
    }


def _bell_profile(step_idx: int, total_steps: int) -> float:
    """Smooth ramp-up profile (0.45 -> 1.0) so surges resemble organic epidemic onset."""
    if total_steps <= 1:
        return 1.0
    frac = step_idx / (total_steps - 1)
    return round(0.45 + 0.55 * (frac ** 0.8), 3)


def build_outbreak_surge_rows(
    *,
    ward_id: str,
    disease: str,
    severity_multiplier: float,
    target_date: date,
    batch_id: str,
    existing_env_by_date: dict[date, dict[str, Any]],
    existing_sig_by_date: dict[date, dict[str, Any]],
    baseline: dict[str, float],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[date]]:
    """Construct organic lagged weather/AQI + syndromic signal rows for an outbreak surge.

    Lag schedules match Member 1's `generate_synthetic_data.py`:
      - dengue: rainfall + humidity surge at t-10..t-5, symptom/OTC/lab rise at t-4..t
      - waterborne: rainfall runoff surge at t-4..t-1, ORS/triage/lab rise at t-3..t
      - respiratory: PM2.5/PM10/AQI spike + cooler min temp at t-3..t-1, inhaler/triage/lab rise at t-3..t
    """
    m = float(severity_multiplier)
    env_rows: list[dict[str, Any]] = []
    sig_rows: list[dict[str, Any]] = []
    touched_dates: set[date] = set()

    if disease == "dengue":
        env_offsets = list(range(-10, -4))  # 6 days lagged rain/humidity
        sig_offsets = list(range(-4, 1))    # 5 days rising leading signals
        for idx, offset in enumerate(env_offsets):
            dt = target_date + timedelta(days=offset)
            touched_dates.add(dt)
            row = dict(existing_env_by_date.get(dt) or _default_env_row(ward_id, dt, baseline))
            ramp = _bell_profile(idx, len(env_offsets))
            row["rainfall_mm"] = round(float(row["rainfall_mm"]) + (38.0 * m * ramp), 2)
            row["humidity_pct"] = round(min(98.0, max(float(row["humidity_pct"]), 76.0) + 10.0 * ramp), 2)
            row["temp_mean_c"] = round(27.5 + 0.4 * (1.0 - ramp), 2)
            row["temp_min_c"] = round(row["temp_mean_c"] - 4.2, 2)
            row["temp_max_c"] = round(row["temp_mean_c"] + 4.2, 2)
            row["source"] = f"demo_inject:{batch_id}"
            env_rows.append(row)

        for idx, offset in enumerate(sig_offsets):
            dt = target_date + timedelta(days=offset)
            touched_dates.add(dt)
            row = dict(existing_sig_by_date.get(dt) or _default_signal_row(ward_id, dt, baseline))
            ramp = _bell_profile(idx, len(sig_offsets))
            add_triage = max(1, int(round(12 * m * ramp)))
            add_para = max(1, int(round(52 * m * ramp)))
            add_ors = max(1, int(round(12 * m * ramp)))
            add_lab_pos = max(1, int(round(7 * m * ramp)))
            add_lab_total = max(add_lab_pos, int(round(add_lab_pos * 2.1)))
            add_hosp = max(1, int(round(3 * m * ramp)))
            add_cases = max(add_triage, int(round(16 * m * ramp)))

            row["triage_dengue"] = int(row["triage_dengue"]) + add_triage
            row["triage_total"] = int(row["triage_dengue"]) + int(row["triage_respiratory"]) + int(row["triage_waterborne"])
            row["otc_paracetamol"] = int(row["otc_paracetamol"]) + add_para
            row["otc_ors"] = int(row["otc_ors"]) + add_ors
            row["lab_positive_dengue"] = int(row["lab_positive_dengue"]) + add_lab_pos
            row["lab_tests_total"] = int(row["lab_tests_total"]) + add_lab_total
            row["hospital_admissions_dengue"] = int(row["hospital_admissions_dengue"]) + add_hosp
            row["hospital_admissions_total"] = (
                int(row["hospital_admissions_dengue"])
                + int(row["hospital_admissions_respiratory"])
                + int(row["hospital_admissions_waterborne"])
            )
            row["cases_dengue"] = int(row["cases_dengue"]) + add_cases
            sig_rows.append(row)

    elif disease == "waterborne":
        env_offsets = list(range(-4, 0))   # 4 days runoff lag
        sig_offsets = list(range(-3, 1))   # 4 days GI/ORS/lab surge
        for idx, offset in enumerate(env_offsets):
            dt = target_date + timedelta(days=offset)
            touched_dates.add(dt)
            row = dict(existing_env_by_date.get(dt) or _default_env_row(ward_id, dt, baseline))
            ramp = _bell_profile(idx, len(env_offsets))
            row["rainfall_mm"] = round(float(row["rainfall_mm"]) + (44.0 * m * ramp), 2)
            row["humidity_pct"] = round(min(98.0, float(row["humidity_pct"]) + 14.0 * ramp), 2)
            row["temp_mean_c"] = round(max(float(row["temp_mean_c"]), 31.0), 2)
            row["temp_min_c"] = round(row["temp_mean_c"] - 4.5, 2)
            row["temp_max_c"] = round(row["temp_mean_c"] + 5.0, 2)
            row["source"] = f"demo_inject:{batch_id}"
            env_rows.append(row)

        for idx, offset in enumerate(sig_offsets):
            dt = target_date + timedelta(days=offset)
            touched_dates.add(dt)
            row = dict(existing_sig_by_date.get(dt) or _default_signal_row(ward_id, dt, baseline))
            ramp = _bell_profile(idx, len(sig_offsets))
            add_triage = max(1, int(round(13 * m * ramp)))
            add_ors = max(1, int(round(58 * m * ramp)))
            add_para = max(1, int(round(20 * m * ramp)))
            add_abx = max(1, int(round(18 * m * ramp)))
            add_lab_pos = max(1, int(round(6 * m * ramp)))
            add_lab_total = max(add_lab_pos, int(round(add_lab_pos * 2.0)))
            add_hosp = max(1, int(round(2 * m * ramp)))
            add_cases = max(add_triage, int(round(15 * m * ramp)))

            row["triage_waterborne"] = int(row["triage_waterborne"]) + add_triage
            row["triage_total"] = int(row["triage_dengue"]) + int(row["triage_respiratory"]) + int(row["triage_waterborne"])
            row["otc_ors"] = int(row["otc_ors"]) + add_ors
            row["otc_paracetamol"] = int(row["otc_paracetamol"]) + add_para
            row["otc_antibiotics"] = int(row["otc_antibiotics"]) + add_abx
            row["lab_positive_waterborne"] = int(row["lab_positive_waterborne"]) + add_lab_pos
            row["lab_tests_total"] = int(row["lab_tests_total"]) + add_lab_total
            row["hospital_admissions_waterborne"] = int(row["hospital_admissions_waterborne"]) + add_hosp
            row["hospital_admissions_total"] = (
                int(row["hospital_admissions_dengue"])
                + int(row["hospital_admissions_respiratory"])
                + int(row["hospital_admissions_waterborne"])
            )
            row["cases_waterborne"] = int(row["cases_waterborne"]) + add_cases
            sig_rows.append(row)

    elif disease == "respiratory":
        env_offsets = list(range(-3, 0))   # 3 days AQI + cold lag
        sig_offsets = list(range(-3, 1))   # 4 days respiratory surge
        for idx, offset in enumerate(env_offsets):
            dt = target_date + timedelta(days=offset)
            touched_dates.add(dt)
            row = dict(existing_env_by_date.get(dt) or _default_env_row(ward_id, dt, baseline))
            ramp = _bell_profile(idx, len(env_offsets))
            pm25 = round(min(480.0, float(row.get("pm25") or 42.0) + (95.0 * m * ramp)), 2)
            pm10 = round(min(580.0, max(float(row.get("pm10") or 78.0), pm25 * 1.75) + (45.0 * m * ramp)), 2)
            row["pm25"] = pm25
            row["pm10"] = pm10
            row["aqi"] = compute_cpcb_aqi(pm25, pm10)
            row["temp_min_c"] = round(min(float(row.get("temp_min_c") or 15.0), 11.5 - 1.5 * ramp), 2)
            row["temp_mean_c"] = round(min(float(row["temp_mean_c"]), row["temp_min_c"] + 5.5), 2)
            row["temp_max_c"] = round(row["temp_mean_c"] + 6.0, 2)
            row["source"] = f"demo_inject:{batch_id}"
            env_rows.append(row)

        for idx, offset in enumerate(sig_offsets):
            dt = target_date + timedelta(days=offset)
            touched_dates.add(dt)
            row = dict(existing_sig_by_date.get(dt) or _default_signal_row(ward_id, dt, baseline))
            ramp = _bell_profile(idx, len(sig_offsets))
            add_triage = max(1, int(round(14 * m * ramp)))
            add_inhalers = max(1, int(round(36 * m * ramp)))
            add_para = max(1, int(round(26 * m * ramp)))
            add_abx = max(1, int(round(22 * m * ramp)))
            add_lab_pos = max(1, int(round(6 * m * ramp)))
            add_lab_total = max(add_lab_pos, int(round(add_lab_pos * 2.2)))
            add_hosp = max(1, int(round(3 * m * ramp)))
            add_cases = max(add_triage, int(round(16 * m * ramp)))

            row["triage_respiratory"] = int(row["triage_respiratory"]) + add_triage
            row["triage_total"] = int(row["triage_dengue"]) + int(row["triage_respiratory"]) + int(row["triage_waterborne"])
            row["otc_inhalers"] = int(row["otc_inhalers"]) + add_inhalers
            row["otc_paracetamol"] = int(row["otc_paracetamol"]) + add_para
            row["otc_antibiotics"] = int(row["otc_antibiotics"]) + add_abx
            row["lab_positive_respiratory"] = int(row["lab_positive_respiratory"]) + add_lab_pos
            row["lab_tests_total"] = int(row["lab_tests_total"]) + add_lab_total
            row["hospital_admissions_respiratory"] = int(row["hospital_admissions_respiratory"]) + add_hosp
            row["hospital_admissions_total"] = (
                int(row["hospital_admissions_dengue"])
                + int(row["hospital_admissions_respiratory"])
                + int(row["hospital_admissions_waterborne"])
            )
            row["cases_respiratory"] = int(row["cases_respiratory"]) + add_cases
            sig_rows.append(row)
    else:
        raise ValidationDomainError(f"Unsupported disease '{disease}'. Expected dengue, respiratory, or waterborne.")

    return env_rows, sig_rows, sorted(touched_dates)
