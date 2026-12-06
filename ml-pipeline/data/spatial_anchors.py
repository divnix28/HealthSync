"""Dynamic K-Means spatial anchor clustering for any region's wards.geojson."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_WARDS_PATH = REPO_ROOT / "contracts" / "wards.geojson"


@dataclass(frozen=True)
class SpatialAnchor:
    """Representative geographic anchor point for batched weather/AQI fetching."""

    anchor_id: str
    lat: float
    lng: float
    ward_count: int


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in kilometers between two (lat, lng) coordinates."""
    r = 6371.0088
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def load_wards_metadata(wards_path: Path | None = None) -> pd.DataFrame:
    """Load canonical ward properties from ``/contracts/wards.geojson``."""
    path = wards_path or DEFAULT_WARDS_PATH
    if not path.exists():
        raise FileNotFoundError(f"Canonical wards contract not found: {path}")

    with path.open("r", encoding="utf-8") as fh:
        fc = json.load(fh)

    rows: list[dict[str, Any]] = []
    for feat in fc.get("features", []):
        props = feat.get("properties") or {}
        rows.append(
            {
                "ward_id": str(props["ward_id"]),
                "ward_number": int(props["ward_number"]),
                "ward_name": str(props["ward_name"]),
                "zone_no": int(props["zone_no"]),
                "centroid_lat": float(props["centroid_lat"]),
                "centroid_lng": float(props["centroid_lng"]),
                "population_est": int(props["population_est"]),
            }
        )

    if not rows:
        raise ValueError(f"No ward features found in {path}")

    return pd.DataFrame(rows).sort_values("ward_number").reset_index(drop=True)


def cluster_ward_anchors(
    wards_df: pd.DataFrame,
    n_anchors: int = 7,
    random_state: int = 42,
) -> tuple[list[SpatialAnchor], pd.DataFrame]:
    """Cluster ward centroids into 6-8 (or <= ward_count) spatial anchor points via K-Means.

    Returns:
        Tuple of (list of SpatialAnchor, wards_df copy with ``anchor_id`` and ``anchor_distance_km``).
    """
    if wards_df.empty:
        raise ValueError("wards_df must not be empty")

    if len(wards_df) >= 6:
        k = max(6, min(8, int(n_anchors)))
    else:
        k = len(wards_df)
    k = min(k, len(wards_df))

    coords = wards_df[["centroid_lat", "centroid_lng"]].to_numpy(dtype=np.float64)
    # Scale longitude by cos(mean_lat) so K-Means distance approximates isotropic km.
    mean_lat_rad = math.radians(float(coords[:, 0].mean()))
    scaled = np.column_stack([coords[:, 0], coords[:, 1] * math.cos(mean_lat_rad)])

    kmeans = KMeans(n_clusters=k, random_state=random_state, n_init=10)
    labels = kmeans.fit_predict(scaled)

    # Sort cluster IDs deterministically by (lat, lng) so ANCHOR_01..ANCHOR_0k are reproducible.
    raw_centers = kmeans.cluster_centers_
    unscaled_centers = [
        (idx, float(raw_centers[idx, 0]), float(raw_centers[idx, 1] / max(math.cos(mean_lat_rad), 1e-6)))
        for idx in range(k)
    ]
    unscaled_centers.sort(key=lambda item: (round(item[1], 5), round(item[2], 5)))
    remap = {old_idx: new_idx for new_idx, (old_idx, _, _) in enumerate(unscaled_centers)}

    mapped_labels = np.array([remap[int(lbl)] for lbl in labels], dtype=int)
    anchors: list[SpatialAnchor] = []
    for new_idx, (_, clat, clng) in enumerate(unscaled_centers):
        anchors.append(
            SpatialAnchor(
                anchor_id=f"ANCHOR_{new_idx + 1:02d}",
                lat=round(clat, 5),
                lng=round(clng, 5),
                ward_count=int((mapped_labels == new_idx).sum()),
            )
        )

    assigned = wards_df.copy()
    assigned["anchor_id"] = [anchors[idx].anchor_id for idx in mapped_labels]
    assigned["anchor_distance_km"] = [
        round(
            haversine_km(
                float(row.centroid_lat),
                float(row.centroid_lng),
                anchors[idx].lat,
                anchors[idx].lng,
            ),
            4,
        )
        for row, idx in zip(assigned.itertuples(index=False), mapped_labels)
    ]

    return anchors, assigned
