"""Multi-factor bed-aware hospital ranking optimizer and capacity validation helpers.

Combines:
  - Real road driving ETA (lower is better, dominant factor for emergency care)
  - Remaining available beds/oxygen for the requested need (diminishing returns via log1p)
  - Current occupancy pressure (penalizes saturated facilities to balance load)
"""

from __future__ import annotations

import math
from typing import Any

from ..deps import ConflictError, ValidationDomainError
from ..geo_utils import DEFAULT_OSRM_DEADLINE_SECONDS, estimate_routes_batch

NEED_FIELD_MAP: dict[str, tuple[str, str, str]] = {
    "general": ("general_available", "general_total", "general_occupied"),
    "icu": ("icu_available", "icu_total", "icu_occupied"),
    "oxygen": ("oxygen_available", "oxygen_total", "oxygen_occupied"),
}

# Weights sum to 1.0 (higher optimization_score = better choice)
WEIGHT_ETA = 0.55
WEIGHT_AVAILABILITY = 0.25
WEIGHT_PRESSURE = 0.20


def extract_need_capacity(hospital: dict[str, Any], need: str) -> tuple[int, int, float]:
    """Return `(available, total, occupancy_ratio)` for requested `need`."""
    avail_key, total_key, occ_key = NEED_FIELD_MAP[need]
    held_key = f"{need}_held"

    total = max(0, int(hospital.get(total_key, 0)))
    if avail_key in hospital and hospital[avail_key] is not None:
        available = max(0, int(hospital[avail_key]))
    else:
        occupied = max(0, int(hospital.get(occ_key, 0)))
        held = max(0, int(hospital.get(held_key, 0)))
        available = max(0, total - occupied - held)

    if total > 0:
        occupancy_ratio = min(1.0, max(0.0, 1.0 - (available / total)))
    else:
        occupancy_ratio = 1.0
    return available, total, round(occupancy_ratio, 4)


def rank_hospitals(
    *,
    origin_lat: float,
    origin_lng: float,
    need: str,
    hospitals: list[dict[str, Any]],
    cached_matrix: dict[tuple[str, str], dict[str, float]] | None = None,
    origin_key: str | None = None,
    osrm_base_url: str | None = None,
    hard_deadline_sec: float = DEFAULT_OSRM_DEADLINE_SECONDS,
    enable_osrm: bool = True,
    osrm_fetcher: Any = None,
) -> tuple[list[dict[str, Any]], bool]:
    """Filter zero-capacity hospitals, fetch road routes (<=2s deadline), and rank."""
    eligible: list[tuple[dict[str, Any], int, int, float]] = []
    for hosp in hospitals:
        available, total, occupancy_ratio = extract_need_capacity(hosp, need)
        if available > 0 and total > 0:
            eligible.append((hosp, available, total, occupancy_ratio))

    if not eligible:
        return [], False

    destinations = [
        {
            "id": str(h["hospital_id"]),
            "lat": float(h["lat"]),
            "lng": float(h["lng"]),
        }
        for h, _, _, _ in eligible
    ]

    routes_by_id, osrm_degraded = estimate_routes_batch(
        origin_lat,
        origin_lng,
        destinations,
        osrm_base_url=osrm_base_url,
        hard_deadline_sec=hard_deadline_sec,
        cached_matrix=cached_matrix,
        origin_key=origin_key,
        enable_osrm=enable_osrm,
        osrm_fetcher=osrm_fetcher,
    )

    max_eta = max(max(routes_by_id[str(h["hospital_id"])].eta_minutes, 1.0) for h, _, _, _ in eligible)
    max_log_avail = max(math.log1p(avail) for _, avail, _, _ in eligible)

    ranked: list[dict[str, Any]] = []
    for hosp, available, total, occupancy_ratio in eligible:
        hid = str(hosp["hospital_id"])
        route = routes_by_id[hid]

        # Normalize components to [0, 1] where 1.0 is optimal
        eta_component = 1.0 - min(1.0, route.eta_minutes / max_eta) if max_eta > 0 else 1.0
        avail_component = (math.log1p(available) / max_log_avail) if max_log_avail > 0 else 0.0
        pressure_component = 1.0 - occupancy_ratio

        # Slight absolute penalty for very long drives even if all hospitals are distant
        absolute_eta_factor = 1.0 / (1.0 + (route.eta_minutes / 30.0))
        score = 100.0 * (
            WEIGHT_ETA * (0.65 * eta_component + 0.35 * absolute_eta_factor)
            + WEIGHT_AVAILABILITY * avail_component
            + WEIGHT_PRESSURE * pressure_component
        )

        ranked.append(
            {
                "hospital_id": hid,
                "name": str(hosp.get("name", hid)),
                "ward_id": str(hosp["ward_id"]),
                "location": {"lat": float(hosp["lat"]), "lng": float(hosp["lng"])},
                "need": need,
                "available_capacity": available,
                "total_capacity": total,
                "occupancy_ratio": occupancy_ratio,
                "distance_km": route.distance_km,
                "eta_minutes": route.eta_minutes,
                "routing_source": route.source,
                "optimization_score": round(score, 2),
                "route_geojson": route.route_geojson,
            }
        )

    ranked.sort(key=lambda item: (-item["optimization_score"], item["eta_minutes"], -item["available_capacity"]))
    return ranked, osrm_degraded


def validate_capacity_patch(
    current: dict[str, Any],
    patch: dict[str, int | None],
) -> dict[str, int]:
    """Validate capacity updates against non-negativity, totals, and active 15-min holds."""
    updates: dict[str, int] = {}
    for bucket in ("general", "icu", "oxygen"):
        cur_total = int(current[bucket]["total"])
        cur_occ = int(current[bucket]["occupied"])
        cur_held = int(current[bucket]["held"])

        new_total = patch.get(f"{bucket}_total")
        new_occ = patch.get(f"{bucket}_occupied")

        if new_total is None and new_occ is None:
            continue

        target_total = cur_total if new_total is None else int(new_total)
        target_occ = cur_occ if new_occ is None else int(new_occ)

        if target_total < 0 or target_occ < 0:
            raise ValidationDomainError(f"{bucket} capacity values cannot be negative.")
        if target_occ + cur_held > target_total:
            raise ConflictError(
                f"Cannot apply {bucket} update (total={target_total}, occupied={target_occ}) "
                f"with {cur_held} active reservation hold(s)."
            )

        if new_total is not None:
            updates[f"{bucket}_total"] = target_total
        if new_occ is not None:
            updates[f"{bucket}_occupied"] = target_occ

    return updates
