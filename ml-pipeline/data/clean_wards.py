"""City-agnostic GIS cleaning and ward adjacency generator.

Reads ``/seeds/{region}/raw_wards.geojson`` (plus optional
``/seeds/{region}/region_config.json``), repairs geometries, dissolves
duplicate ward records, simplifies polygons within a target file-size budget,
standardizes ward properties, and writes:
  - ``/contracts/wards.geojson``
  - ``/contracts/ward_adjacency.json``
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
from shapely.geometry import GeometryCollection, LineString, MultiPolygon, Polygon, shape
from shapely.ops import unary_union
from shapely.validation import make_valid

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_REGION = "bhopal"
DEFAULT_BUFFER_METERS = 50.0
DEFAULT_MAX_SIZE_KB = 950.0


def _close_ring(ring: list[list[float]]) -> list[list[float]]:
    """Ensure a GeoJSON coordinate ring starts and ends at the exact same point."""
    if len(ring) >= 3 and ring[0] != ring[-1]:
        return [*ring, ring[0]]
    return ring


def _fix_raw_geometry(geom_dict: dict[str, Any]) -> Any:
    """Repair unclosed rings and self-intersections, returning polygonal geometry."""
    gtype = geom_dict.get("type")
    coords = geom_dict.get("coordinates")
    if gtype == "Polygon" and coords:
        geom_dict = {"type": "Polygon", "coordinates": [_close_ring(r) for r in coords]}
    elif gtype == "MultiPolygon" and coords:
        geom_dict = {
            "type": "MultiPolygon",
            "coordinates": [[_close_ring(r) for r in poly] for poly in coords],
        }

    geom = make_valid(shape(geom_dict))
    if isinstance(geom, GeometryCollection):
        polys = [g for g in geom.geoms if isinstance(g, (Polygon, MultiPolygon))]
        if polys:
            geom = unary_union(polys)
    return geom


def _pick_prop(props: dict[str, Any], candidates: tuple[str, ...]) -> Any:
    """Case-insensitive property lookup across candidate key names."""
    lowered = {str(k).lower(): v for k, v in props.items()}
    for key in candidates:
        if key.lower() in lowered:
            return lowered[key.lower()]
    return None


def _parse_int(value: Any) -> int | None:
    """Parse an integer cleanly from strings like '23744 ' or '07', returning None if blank."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    match = re.search(r"-?\d+", text)
    return int(match.group(0)) if match else None


def _clean_text(value: Any, fallback: str) -> str:
    """Normalize whitespace and tabs in ward name strings."""
    if value is None:
        return fallback
    cleaned = re.sub(r"\s+", " ", str(value)).strip()
    return cleaned if cleaned else fallback


def _load_region_config(seed_dir: Path, region: str) -> dict[str, Any]:
    """Load optional region_config.json from the region seed directory."""
    config_path = seed_dir / "region_config.json"
    if config_path.exists():
        with config_path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    return {
        "region_id": region,
        "region_name": region.replace("_", " ").title(),
        "ward_id_prefix": re.sub(r"[^A-Z0-9]", "", region.upper())[:4] or "WARD",
        "ward_id_padding": 2,
        "default_population": 20000,
        "ward_names": {},
        "barriers": [],
    }


def _simplify_within_budget(
    gdf_wgs84: gpd.GeoDataFrame,
    metric_crs: Any,
    max_size_bytes: int,
) -> tuple[gpd.GeoDataFrame, float]:
    """Apply light topology-preserving simplification until serialized GeoJSON <= budget."""
    tolerances_m = [10.0, 15.0, 20.0, 30.0, 45.0, 60.0, 85.0, 120.0]
    gdf_metric = gdf_wgs84.to_crs(metric_crs)

    for tol in tolerances_m:
        candidate = gdf_metric.copy()
        candidate["geometry"] = candidate.geometry.simplify(tol, preserve_topology=True)
        candidate["geometry"] = candidate.geometry.apply(make_valid)
        candidate_wgs = candidate.to_crs("EPSG:4326")
        payload_bytes = len(candidate_wgs.to_json(drop_id=True).encode("utf-8"))
        if payload_bytes <= max_size_bytes:
            return candidate_wgs, tol

    # Final fallback at largest tolerance if geometry has unusually high vertex density.
    candidate = gdf_metric.copy()
    candidate["geometry"] = candidate.geometry.simplify(tolerances_m[-1], preserve_topology=True).apply(make_valid)
    return candidate.to_crs("EPSG:4326"), tolerances_m[-1]


def _build_barriers(config: dict[str, Any]) -> list[tuple[LineString, set[tuple[str, str]]]]:
    """Construct barrier LineStrings and allowed bridge pairs from region config."""
    barriers: list[tuple[LineString, set[tuple[str, str]]]] = []
    for item in config.get("barriers", []):
        coords = item.get("line")
        if not coords or len(coords) < 2:
            continue
        allowed: set[tuple[str, str]] = set()
        for pair in item.get("allow_bridge_pairs", []):
            if len(pair) == 2:
                a, b = str(pair[0]), str(pair[1])
                allowed.add((a, b))
                allowed.add((b, a))
        barriers.append((LineString(coords), allowed))
    return barriers


def _crosses_barrier(
    ward_a: str,
    ward_b: str,
    pt_a: tuple[float, float],
    pt_b: tuple[float, float],
    barriers: list[tuple[LineString, set[tuple[str, str]]]],
) -> bool:
    """Return True if the centroid connector crosses a configured physical barrier."""
    if not barriers:
        return False
    connector = LineString([pt_a, pt_b])
    for barrier_line, allowed_bridges in barriers:
        if (ward_a, ward_b) in allowed_bridges:
            continue
        if connector.intersects(barrier_line):
            return True
    return False


def clean_and_build_contracts(
    region: str = DEFAULT_REGION,
    *,
    seeds_root: Path | None = None,
    contracts_root: Path | None = None,
    id_prefix: str | None = None,
    buffer_meters: float = DEFAULT_BUFFER_METERS,
    max_size_kb: float = DEFAULT_MAX_SIZE_KB,
) -> dict[str, Any]:
    """Clean raw ward boundaries and write ``wards.geojson`` + ``ward_adjacency.json``."""
    seeds_dir = (seeds_root or (REPO_ROOT / "seeds")) / region
    contracts_dir = contracts_root or (REPO_ROOT / "contracts")
    contracts_dir.mkdir(parents=True, exist_ok=True)

    raw_path = seeds_dir / "raw_wards.geojson"
    if not raw_path.exists():
        raise FileNotFoundError(f"Raw wards GeoJSON not found: {raw_path}")

    config = _load_region_config(seeds_dir, region)
    prefix = id_prefix or config.get("ward_id_prefix") or "WARD"
    padding = int(config.get("ward_id_padding", 2))
    name_map: dict[str, str] = {str(k): str(v) for k, v in config.get("ward_names", {}).items()}
    default_pop = int(config.get("default_population", 20000))

    with raw_path.open("r", encoding="utf-8") as fh:
        raw_fc = json.load(fh)

    records: list[dict[str, Any]] = []
    for idx, feat in enumerate(raw_fc.get("features", []), start=1):
        geom_raw = feat.get("geometry")
        if not geom_raw:
            continue
        geom = _fix_raw_geometry(geom_raw)
        if geom.is_empty:
            continue

        props = feat.get("properties") or {}
        ward_number = _parse_int(
            _pick_prop(props, ("ward_number", "Ward_Number", "ward_no", "WARD_NO", "ward"))
        )
        if ward_number is None:
            ward_number = idx

        zone_no = _parse_int(_pick_prop(props, ("zone_no", "zone", "ZONE", "zone_number")))
        if zone_no is None:
            zone_no = 1

        pop_val = _parse_int(_pick_prop(props, ("population_est", "population", "POP", "pop")))
        raw_name = _pick_prop(props, ("ward_name", "Name", "name", "WARD_NAME"))
        mapped_name = name_map.get(str(ward_number))
        ward_name = mapped_name or _clean_text(raw_name, fallback=f"Ward {ward_number}")

        records.append(
            {
                "ward_number": int(ward_number),
                "ward_name": ward_name,
                "zone_no": int(zone_no),
                "population_est": pop_val,
                "geometry": geom,
            }
        )

    if not records:
        raise ValueError(f"No valid ward features found in {raw_path}")

    gdf = gpd.GeoDataFrame(records, crs="EPSG:4326")

    # Dissolve duplicate polygons belonging to the same ward_number.
    gdf = (
        gdf.sort_values("ward_number")
        .dissolve(
            by="ward_number",
            as_index=False,
            aggfunc={
                "ward_name": "first",
                "zone_no": "first",
                "population_est": "first",
            },
        )
        .sort_values("ward_number")
        .reset_index(drop=True)
    )

    # Impute missing population_est using zone median, then overall median, then config default.
    pop_series = pd.to_numeric(gdf["population_est"], errors="coerce")
    overall_median = pop_series.median()
    if pd.isna(overall_median):
        overall_median = float(default_pop)
    zone_medians = pop_series.groupby(gdf["zone_no"]).transform("median")
    pop_filled = pop_series.fillna(zone_medians).fillna(overall_median).round().astype(int)
    gdf["population_est"] = pop_filled

    pad_width = max(padding, len(str(int(gdf["ward_number"].max()))))
    gdf["ward_id"] = gdf["ward_number"].apply(lambda n: f"{prefix}_{int(n):0{pad_width}d}")
    gdf["ward_number"] = gdf["ward_number"].astype(int)
    gdf["zone_no"] = gdf["zone_no"].astype(int)

    # Estimate local metric UTM CRS automatically (city-agnostic).
    metric_crs = gdf.estimate_utm_crs()

    # Compute accurate centroids in metric CRS and project to WGS84.
    gdf_metric = gdf.to_crs(metric_crs)
    centroids_wgs = gpd.GeoSeries(gdf_metric.geometry.centroid, crs=metric_crs).to_crs("EPSG:4326")
    gdf["centroid_lng"] = centroids_wgs.x.round(6).astype(float)
    gdf["centroid_lat"] = centroids_wgs.y.round(6).astype(float)

    # Topology-preserving simplification under size budget.
    gdf_clean, used_tol_m = _simplify_within_budget(
        gdf,
        metric_crs=metric_crs,
        max_size_bytes=int(max_size_kb * 1024),
    )

    ordered_cols = [
        "ward_id",
        "ward_number",
        "ward_name",
        "zone_no",
        "centroid_lat",
        "centroid_lng",
        "population_est",
        "geometry",
    ]
    gdf_clean = gdf_clean[ordered_cols].sort_values("ward_number").reset_index(drop=True)

    wards_out_path = contracts_dir / "wards.geojson"
    geojson_dict = json.loads(gdf_clean.to_json(drop_id=True))
    # Round geometry coordinates to 6 decimal places (~0.11m precision) to keep payload compact.
    geojson_dict["features"] = _round_geojson_features(geojson_dict.get("features", []), precision=6)
    with wards_out_path.open("w", encoding="utf-8") as fh:
        json.dump(geojson_dict, fh, ensure_ascii=False, separators=(",", ":"))

    # Build ward adjacency graph in projected metric CRS using buffer_meters.
    gdf_adj = gdf_clean.to_crs(metric_crs).set_index("ward_id")
    buffered_geoms = gdf_adj.geometry.buffer(buffer_meters)
    metric_centroids = gdf_adj.geometry.centroid
    sindex = gdf_adj.sindex
    barriers = _build_barriers(config)

    raw_adjacency: dict[str, list[dict[str, Any]]] = {wid: [] for wid in gdf_adj.index}
    dropped_barrier_edges: list[tuple[str, str]] = []

    for wid_a, buf_a in buffered_geoms.items():
        cand_indices = list(sindex.intersection(buf_a.bounds))
        pt_a_wgs = (float(gdf_adj.loc[wid_a, "centroid_lng"]), float(gdf_adj.loc[wid_a, "centroid_lat"]))
        cent_a_m = metric_centroids.loc[wid_a]

        for pos in cand_indices:
            wid_b = str(gdf_adj.index[pos])
            if wid_b == wid_a:
                continue
            geom_b = gdf_adj.geometry.iloc[pos]
            if not buf_a.intersects(geom_b):
                continue

            pt_b_wgs = (float(gdf_adj.loc[wid_b, "centroid_lng"]), float(gdf_adj.loc[wid_b, "centroid_lat"]))
            if _crosses_barrier(wid_a, wid_b, pt_a_wgs, pt_b_wgs, barriers):
                if wid_a < wid_b:
                    dropped_barrier_edges.append((wid_a, wid_b))
                continue

            cent_b_m = metric_centroids.iloc[pos]
            dist_km = max(float(cent_a_m.distance(cent_b_m)) / 1000.0, 0.25)
            raw_weight = 1.0 / dist_km
            raw_adjacency[wid_a].append(
                {
                    "neighbor_id": wid_b,
                    "distance_km": round(dist_km, 4),
                    "raw_weight": round(raw_weight, 6),
                }
            )

    # Enforce symmetry and normalize weights per ward so outgoing weights sum to 1.0.
    edge_pairs: set[tuple[str, str]] = set()
    for wid_a, neighbors in raw_adjacency.items():
        for entry in neighbors:
            wid_b = entry["neighbor_id"]
            edge_pairs.add((wid_a, wid_b))

    symmetric_adjacency: dict[str, list[dict[str, Any]]] = {}
    edge_count = 0
    for wid_a in gdf_adj.index:
        valid_neighbors = [
            entry for entry in raw_adjacency[wid_a]
            if (entry["neighbor_id"], wid_a) in edge_pairs
        ]
        total_raw = sum(item["raw_weight"] for item in valid_neighbors) or 1.0
        normalized = []
        for item in sorted(valid_neighbors, key=lambda x: x["neighbor_id"]):
            normalized.append(
                {
                    "neighbor_id": item["neighbor_id"],
                    "distance_km": item["distance_km"],
                    "raw_weight": item["raw_weight"],
                    "weight": round(item["raw_weight"] / total_raw, 6),
                }
            )
        symmetric_adjacency[wid_a] = normalized
        edge_count += len(normalized)

    adj_payload = {
        "schema_version": "1.0.0",
        "region": region,
        "ward_count": int(len(gdf_clean)),
        "buffer_meters": float(buffer_meters),
        "directed_edge_count": int(edge_count),
        "undirected_edge_count": int(edge_count // 2),
        "barriers_applied": [b.get("name", "barrier") for b in config.get("barriers", [])],
        "adjacency": symmetric_adjacency,
    }
    adj_out_path = contracts_dir / "ward_adjacency.json"
    with adj_out_path.open("w", encoding="utf-8") as fh:
        json.dump(adj_payload, fh, indent=2)

    file_size_kb = wards_out_path.stat().st_size / 1024.0
    isolated_wards = [wid for wid, nbrs in symmetric_adjacency.items() if not nbrs]

    return {
        "region": region,
        "ward_count": int(len(gdf_clean)),
        "wards_geojson_path": str(wards_out_path),
        "wards_geojson_size_kb": round(file_size_kb, 2),
        "simplification_tolerance_m": used_tol_m,
        "adjacency_path": str(adj_out_path),
        "undirected_edge_count": int(edge_count // 2),
        "dropped_barrier_edges": dropped_barrier_edges,
        "isolated_wards": isolated_wards,
        "metric_crs": str(metric_crs),
    }


def _round_coords(coords: Any, precision: int) -> Any:
    """Recursively round GeoJSON coordinate arrays."""
    if isinstance(coords, (list, tuple)):
        if coords and isinstance(coords[0], (int, float)):
            return [round(float(coords[0]), precision), round(float(coords[1]), precision)]
        return [_round_coords(item, precision) for item in coords]
    return coords


def _round_geojson_features(features: list[dict[str, Any]], precision: int = 6) -> list[dict[str, Any]]:
    """Round coordinates on all GeoJSON features."""
    for feat in features:
        geom = feat.get("geometry")
        if geom and "coordinates" in geom:
            geom["coordinates"] = _round_coords(geom["coordinates"], precision)
    return features


def main() -> None:
    parser = argparse.ArgumentParser(description="Clean raw region wards GeoJSON and build adjacency graph.")
    parser.add_argument("--region", default=DEFAULT_REGION, help="Region folder under /seeds/ (default: bhopal)")
    parser.add_argument("--id-prefix", default=None, help="Optional override for ward_id prefix")
    parser.add_argument("--buffer-meters", type=float, default=DEFAULT_BUFFER_METERS, help="Adjacency buffer in meters")
    parser.add_argument("--max-size-kb", type=float, default=DEFAULT_MAX_SIZE_KB, help="Max wards.geojson size in KB")
    args = parser.parse_args()

    summary = clean_and_build_contracts(
        region=args.region,
        id_prefix=args.id_prefix,
        buffer_meters=args.buffer_meters,
        max_size_kb=args.max_size_kb,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
