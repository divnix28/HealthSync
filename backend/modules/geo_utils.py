"""City-agnostic geographic utilities and OSRM road-time client with 2-second hard deadline.

Coordinate Order Law:
  - Public Python function args and JSON API payloads use explicit `(lat, lng)`.
  - OSRM URLs and GeoJSON `LineString.coordinates` strictly use `(lng, lat)`.
  - Zero hardcoded city bounds, map centers, or water-body names.
"""

from __future__ import annotations

import math
import os
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
from dataclasses import dataclass
from typing import Any

import requests

from .deps import RegionBBox, ValidationDomainError

EARTH_RADIUS_KM = 6371.0088
DEFAULT_ROAD_DETOUR_FACTOR = 1.35
DEFAULT_AVG_URBAN_SPEED_KMH = float(os.getenv("ROUTING_FALLBACK_SPEED_KMH", "28.0"))
DEFAULT_OSRM_BASE_URL = os.getenv("OSRM_BASE_URL", "https://router.project-osrm.org").rstrip("/")
DEFAULT_OSRM_DEADLINE_SECONDS = 2.0


@dataclass(frozen=True)
class RouteEstimate:
    """Computed driving route between origin and destination."""

    distance_km: float
    eta_minutes: float
    source: str  # "osrm" | "cached_matrix" | "haversine_fallback"
    route_geojson: dict[str, Any]


def validate_wgs84(lat: float, lng: float) -> None:
    """Validate universal WGS-84 bounds."""
    if not (math.isfinite(lat) and math.isfinite(lng)):
        raise ValidationDomainError("Coordinates must be finite numbers.")
    if not (-90.0 <= lat <= 90.0):
        raise ValidationDomainError(f"Latitude {lat} is outside WGS-84 bounds [-90, 90].")
    if not (-180.0 <= lng <= 180.0):
        raise ValidationDomainError(f"Longitude {lng} is outside WGS-84 bounds [-180, 180].")


def validate_point_in_region(lat: float, lng: float, bbox: RegionBBox, buffer_deg: float = 0.02) -> None:
    """Validate a coordinate dynamically against the loaded `ops_wards` PostGIS bounding box."""
    validate_wgs84(lat, lng)
    min_lat = bbox.min_lat - buffer_deg
    max_lat = bbox.max_lat + buffer_deg
    min_lng = bbox.min_lng - buffer_deg
    max_lng = bbox.max_lng + buffer_deg
    if not (min_lat <= lat <= max_lat and min_lng <= lng <= max_lng):
        raise ValidationDomainError(
            f"Coordinates ({{lat: {lat}, lng: {lng}}}) lie outside active region "
            f"'{bbox.region_name}' bounding box "
            f"(lat [{bbox.min_lat:.4f}, {bbox.max_lat:.4f}], lng [{bbox.min_lng:.4f}, {bbox.max_lng:.4f}])."
        )


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in kilometers between two `(lat, lng)` points."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    )
    return 2.0 * EARTH_RADIUS_KM * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def make_straight_geojson(lat1: float, lng1: float, lat2: float, lng2: float) -> dict[str, Any]:
    """Return a GeoJSON LineString strictly in `[lng, lat]` order."""
    return {
        "type": "LineString",
        "coordinates": [
            [round(float(lng1), 6), round(float(lat1), 6)],
            [round(float(lng2), 6), round(float(lat2), 6)],
        ],
    }


def haversine_fallback_route(
    lat1: float,
    lng1: float,
    lat2: float,
    lng2: float,
    *,
    detour_factor: float = DEFAULT_ROAD_DETOUR_FACTOR,
    avg_speed_kmh: float = DEFAULT_AVG_URBAN_SPEED_KMH,
) -> RouteEstimate:
    """Deterministic `Haversine * 1.35` driving distance and ETA fallback."""
    straight_km = haversine_km(lat1, lng1, lat2, lng2)
    road_km = straight_km * detour_factor
    speed = max(avg_speed_kmh, 5.0)
    eta_min = (road_km / speed) * 60.0
    return RouteEstimate(
        distance_km=round(road_km, 3),
        eta_minutes=round(max(eta_min, 0.5 if road_km > 0.05 else 0.0), 2),
        source="haversine_fallback",
        route_geojson=make_straight_geojson(lat1, lng1, lat2, lng2),
    )


def _fetch_osrm_single(
    origin_lat: float,
    origin_lng: float,
    dest_lat: float,
    dest_lng: float,
    *,
    base_url: str,
    timeout_sec: float,
) -> RouteEstimate:
    """Query OSRM driving route API using strict `(lng, lat)` URL coordinate ordering."""
    # OSRM expects: /route/v1/driving/{lng1},{lat1};{lng2},{lat2}
    url = (
        f"{base_url}/route/v1/driving/"
        f"{origin_lng:.6f},{origin_lat:.6f};{dest_lng:.6f},{dest_lat:.6f}"
        "?overview=full&geometries=geojson"
    )
    connect_timeout = min(1.0, max(0.2, timeout_sec * 0.5))
    read_timeout = max(0.2, timeout_sec)
    resp = requests.get(url, timeout=(connect_timeout, read_timeout))
    resp.raise_for_status()
    payload = resp.json()
    routes = payload.get("routes") or []
    if not routes:
        raise ValueError("OSRM returned empty routes array.")

    best = routes[0]
    distance_km = float(best["distance"]) / 1000.0
    eta_minutes = float(best["duration"]) / 60.0
    geometry = best.get("geometry")
    if (
        not isinstance(geometry, dict)
        or geometry.get("type") != "LineString"
        or not isinstance(geometry.get("coordinates"), list)
        or len(geometry["coordinates"]) < 2
    ):
        geometry = make_straight_geojson(origin_lat, origin_lng, dest_lat, dest_lng)

    return RouteEstimate(
        distance_km=round(distance_km, 3),
        eta_minutes=round(eta_minutes, 2),
        source="osrm",
        route_geojson=geometry,
    )


def estimate_routes_batch(
    origin_lat: float,
    origin_lng: float,
    destinations: list[dict[str, Any]],
    *,
    osrm_base_url: str | None = None,
    hard_deadline_sec: float = DEFAULT_OSRM_DEADLINE_SECONDS,
    cached_matrix: dict[tuple[str, str], dict[str, float]] | None = None,
    origin_key: str | None = None,
    enable_osrm: bool = True,
    osrm_fetcher: Any = None,
) -> tuple[dict[str, RouteEstimate], bool]:
    """Compute road driving routes to multiple destinations under a strict global 2-second deadline.

    Each destination dict must contain: `id`, `lat`, `lng`.

    Fallback order per destination:
      1. Live OSRM driving route (only while within `hard_deadline_sec`, strictly capped <= 2.0s).
      2. Pre-cached road-distance matrix (`cached_matrix[(origin_key, dest_id)]` or vice versa).
      3. `Haversine * 1.35` driving speed estimate with GeoJSON LineString.

    Returns:
        `(routes_by_id, osrm_degraded)`
    """
    if not destinations:
        return {}, False

    deadline_sec = min(float(hard_deadline_sec), DEFAULT_OSRM_DEADLINE_SECONDS)
    base_url = (osrm_base_url or DEFAULT_OSRM_BASE_URL).rstrip("/")
    fetcher = osrm_fetcher or _fetch_osrm_single
    results: dict[str, RouteEstimate] = {}
    osrm_degraded = False

    def _fallback_for(dest: dict[str, Any]) -> RouteEstimate:
        dest_id = str(dest["id"])
        d_lat = float(dest["lat"])
        d_lng = float(dest["lng"])
        if cached_matrix and origin_key:
            pair = cached_matrix.get((origin_key, dest_id)) or cached_matrix.get((dest_id, origin_key))
            if pair and "distance_km" in pair and "eta_minutes" in pair:
                return RouteEstimate(
                    distance_km=round(float(pair["distance_km"]), 3),
                    eta_minutes=round(float(pair["eta_minutes"]), 2),
                    source="cached_matrix",
                    route_geojson=make_straight_geojson(origin_lat, origin_lng, d_lat, d_lng),
                )
        return haversine_fallback_route(origin_lat, origin_lng, d_lat, d_lng)

    if not enable_osrm:
        for dest in destinations:
            results[str(dest["id"])] = _fallback_for(dest)
        return results, True

    # Run OSRM requests concurrently capped by a SINGLE global deadline so N hospitals never hang.
    start = time.monotonic()
    deadline_at = start + deadline_sec
    max_workers = min(len(destinations), 8)
    executor = ThreadPoolExecutor(max_workers=max_workers)
    futures: dict[str, Any] = {}
    try:
        for dest in destinations:
            dest_id = str(dest["id"])
            remaining = max(0.1, deadline_at - time.monotonic())
            futures[dest_id] = executor.submit(
                fetcher,
                origin_lat,
                origin_lng,
                float(dest["lat"]),
                float(dest["lng"]),
                base_url=base_url,
                timeout_sec=remaining,
            )

        for dest in destinations:
            dest_id = str(dest["id"])
            remaining = max(0.0, deadline_at - time.monotonic())
            try:
                results[dest_id] = futures[dest_id].result(timeout=remaining)
            except (FuturesTimeoutError, Exception):
                osrm_degraded = True
                results[dest_id] = _fallback_for(dest)
    finally:
        # Non-blocking shutdown ensures slow sockets cannot stall API responses past the 2s cap.
        executor.shutdown(wait=False, cancel_futures=True)

    return results, osrm_degraded
