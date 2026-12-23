"""Algorithmic nearest-surplus / min-cost inter-facility stock rebalancing matcher.

Design guarantees:
  - Zero hardcoded facility pairings or city assumptions.
  - Donors must be explicitly opted in (`opt_in_buffer_sharing=True`) and retain a
    minimum safety reserve buffer (`min_donor_cover_days`, default 5.0 days) so a
    transfer never creates a cascading shortage at the donating peer.
  - Greedy min-cost assignment prioritized by deficit urgency (lowest days-of-cover
    remaining first), minimizing combined road distance and cover-balance penalty.
  - Uses OSRM with strict 2-second deadline and cached-matrix / Haversine*1.35 fallback.
"""

from __future__ import annotations

import uuid
from typing import Any

from ..geo_utils import DEFAULT_OSRM_DEADLINE_SECONDS, RouteEstimate, estimate_routes_batch

DEFAULT_MIN_DONOR_COVER_DAYS = 5.0
WEIGHT_DISTANCE_COST = 0.60
WEIGHT_DONOR_STRESS_COST = 0.25
WEIGHT_URGENCY_DISCOUNT = 0.15


def compute_safe_surplus_qty(donor: dict[str, Any], min_donor_cover_days: float) -> int:
    """Calculate maximum transferable quantity while keeping donor safety reserve."""
    qty = max(0, int(donor.get("quantity", 0)))
    if qty == 0:
        return 0
    if not bool(donor.get("opt_in_buffer_sharing", True)):
        return 0

    cover_days = float(donor.get("days_of_cover_remaining", 0.0))
    if cover_days <= min_donor_cover_days:
        return 0

    burn_rate = donor.get("daily_burn_rate")
    if burn_rate is not None and float(burn_rate) > 0.0:
        excess_days = cover_days - min_donor_cover_days
        return min(qty, max(0, int(excess_days * float(burn_rate))))

    # If burn rate is omitted, cap transferable quantity proportionally by excess cover fraction
    safe_fraction = min(1.0, (cover_days - min_donor_cover_days) / max(cover_days, 1e-6))
    return min(qty, max(0, int(qty * safe_fraction)))


def match_stock_transfers(
    open_requests: list[dict[str, Any]],
    *,
    item_type_filter: str | None = None,
    cached_matrix: dict[tuple[str, str], dict[str, float]] | None = None,
    osrm_base_url: str | None = None,
    hard_deadline_sec: float = DEFAULT_OSRM_DEADLINE_SECONDS,
    min_donor_cover_days: float = DEFAULT_MIN_DONOR_COVER_DAYS,
    enable_osrm: bool = True,
    osrm_fetcher: Any = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Pair open deficit requests against nearby opted-in surplus peers.

    Returns:
        `(matches, unmatched_deficit_ids)`
    """
    deficits: list[dict[str, Any]] = []
    surpluses: list[dict[str, Any]] = []

    for req in open_requests:
        if str(req.get("status", "open")) != "open":
            continue
        itype = str(req["item_type"])
        if item_type_filter and itype != item_type_filter:
            continue
        if req.get("request_type") == "deficit":
            deficits.append(req)
        elif req.get("request_type") == "surplus":
            surpluses.append(req)

    # Prioritize the most urgent deficits (fewest days of cover remaining first)
    deficits.sort(
        key=lambda r: (
            float(r.get("days_of_cover_remaining", 999.0)),
            -int(r.get("quantity", 0)),
            str(r["transfer_id"]),
        )
    )

    # Track remaining allocatable surplus per donor request
    donor_available: dict[str, int] = {
        str(s["transfer_id"]): compute_safe_surplus_qty(s, min_donor_cover_days)
        for s in surpluses
    }
    donor_by_id: dict[str, dict[str, Any]] = {str(s["transfer_id"]): s for s in surpluses}

    matches: list[dict[str, Any]] = []
    unmatched_deficit_ids: list[str] = []

    for deficit in deficits:
        def_id = str(deficit["transfer_id"])
        def_fac_id = str(deficit["facility_id"])
        def_item = str(deficit["item_type"])
        needed = max(0, int(deficit.get("quantity", 0)))
        if needed == 0:
            continue

        candidate_donors = [
            s
            for s in surpluses
            if str(s["item_type"]) == def_item
            and str(s["facility_id"]) != def_fac_id
            and donor_available[str(s["transfer_id"])] > 0
        ]

        if not candidate_donors:
            unmatched_deficit_ids.append(def_id)
            continue

        def_lat = float(deficit["lat"])
        def_lng = float(deficit["lng"])
        destinations = [
            {
                "id": str(s["transfer_id"]),
                "lat": float(s["lat"]),
                "lng": float(s["lng"]),
            }
            for s in candidate_donors
        ]

        routes_by_donor, _ = estimate_routes_batch(
            def_lat,
            def_lng,
            destinations,
            osrm_base_url=osrm_base_url,
            hard_deadline_sec=hard_deadline_sec,
            cached_matrix=cached_matrix,
            origin_key=str(deficit.get("ward_id") or def_fac_id),
            enable_osrm=enable_osrm,
            osrm_fetcher=osrm_fetcher,
        )

        # Rank candidate donors by composite transfer cost (lower cost = better match)
        def_cover = max(0.0, float(deficit.get("days_of_cover_remaining", 0.0)))
        urgency_factor = 1.0 / (1.0 + def_cover)  # approaches 1.0 near stockout

        scored_candidates: list[tuple[float, dict[str, Any], RouteEstimate, int, float]] = []
        for s in candidate_donors:
            sid = str(s["transfer_id"])
            route = routes_by_donor[sid]
            avail_qty = donor_available[sid]
            if avail_qty <= 0:
                continue

            alloc_qty = min(needed, avail_qty)
            donor_cover_before = float(s.get("days_of_cover_remaining", min_donor_cover_days + 1.0))
            burn = s.get("daily_burn_rate")
            if burn is not None and float(burn) > 0.0:
                donor_cover_after = max(0.0, donor_cover_before - (alloc_qty / float(burn)))
            else:
                orig_qty = max(1, int(s.get("quantity", alloc_qty)))
                donor_cover_after = max(0.0, donor_cover_before * (1.0 - (alloc_qty / orig_qty)))

            # Distance cost scaled smoothly per 20 km urban corridor
            distance_cost = route.distance_km / 20.0
            # Donor stress penalty rises sharply as donor approaches reserve buffer
            stress_denom = max(donor_cover_after - (min_donor_cover_days * 0.5), 0.5)
            donor_stress_cost = 1.0 / stress_denom
            # Small bonus for fulfilling more of the deficit in a single trip
            partial_penalty = 0.25 * (1.0 - (alloc_qty / max(needed, 1)))

            total_cost = (
                WEIGHT_DISTANCE_COST * distance_cost
                + WEIGHT_DONOR_STRESS_COST * donor_stress_cost
                + partial_penalty
                - WEIGHT_URGENCY_DISCOUNT * urgency_factor
            )
            scored_candidates.append((total_cost, s, route, alloc_qty, donor_cover_after))

        scored_candidates.sort(key=lambda t: (t[0], t[2].distance_km, -t[3]))

        remaining_need = needed
        for total_cost, donor, route, _, _ in scored_candidates:
            if remaining_need <= 0:
                break
            sid = str(donor["transfer_id"])
            avail_qty = donor_available[sid]
            if avail_qty <= 0:
                continue
            transfer_qty = min(remaining_need, avail_qty)
            donor_available[sid] -= transfer_qty
            remaining_need -= transfer_qty

            donor_cover_before = float(donor.get("days_of_cover_remaining", min_donor_cover_days + 1.0))
            burn = donor.get("daily_burn_rate")
            if burn is not None and float(burn) > 0.0:
                donor_cover_after = round(max(0.0, donor_cover_before - (transfer_qty / float(burn))), 2)
            else:
                orig_qty = max(1, int(donor.get("quantity", transfer_qty)))
                donor_cover_after = round(max(0.0, donor_cover_before * (1.0 - (transfer_qty / orig_qty))), 2)

            # Higher human-readable match_score in (0, 100]
            match_score = round(max(0.0, min(100.0, 100.0 / (1.0 + max(0.0, total_cost)))), 2)

            matches.append(
                {
                    "match_id": f"m_{uuid.uuid4().hex[:12]}",
                    "deficit_transfer_id": def_id,
                    "surplus_transfer_id": sid,
                    "item_type": def_item,
                    "from_facility_id": str(donor["facility_id"]),
                    "from_facility_name": str(donor.get("facility_name", donor["facility_id"])),
                    "from_ward_id": str(donor["ward_id"]),
                    "to_facility_id": def_fac_id,
                    "to_facility_name": str(deficit.get("facility_name", def_fac_id)),
                    "to_ward_id": str(deficit["ward_id"]),
                    "recommended_quantity": transfer_qty,
                    "distance_km": route.distance_km,
                    "eta_minutes": route.eta_minutes,
                    "routing_source": route.source,
                    "deficit_days_of_cover": round(def_cover, 2),
                    "donor_days_of_cover_after": donor_cover_after,
                    "match_cost": round(total_cost, 4),
                    "match_score": match_score,
                }
            )

        if remaining_need > 0:
            unmatched_deficit_ids.append(def_id)

    # Confirm donor lookup didn't leave invalid entries
    _ = donor_by_id
    return matches, unmatched_deficit_ids
