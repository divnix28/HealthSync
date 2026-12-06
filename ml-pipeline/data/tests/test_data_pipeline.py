"""Comprehensive verification tests for Member 1 (Data & GIS) deliverables."""

from __future__ import annotations

import json
import sys
from datetime import date, timedelta
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import pytest
from shapely.geometry import Polygon

DATA_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = DATA_DIR.parents[1]
if str(DATA_DIR) not in sys.path:
    sys.path.insert(0, str(DATA_DIR))

from clean_wards import clean_and_build_contracts
from generate_synthetic_data import generate_dataset
from sanitizer import sanitize_signal
from spatial_anchors import cluster_ward_anchors, load_wards_metadata
from weather_aqi_ingest import EnvCache, compute_cpcb_aqi, run_ingestion


def test_contracts_wards_geojson_and_diseases_schema() -> None:
    wards_path = REPO_ROOT / "contracts" / "wards.geojson"
    adj_path = REPO_ROOT / "contracts" / "ward_adjacency.json"
    diseases_path = REPO_ROOT / "contracts" / "diseases.json"

    assert wards_path.exists()
    assert adj_path.exists()
    assert diseases_path.exists()

    # GeoJSON size must stay lightweight (< 1 MB) for smooth Leaflet rendering.
    assert wards_path.stat().st_size < 1024 * 1024

    gdf = gpd.read_file(wards_path)
    expected_cols = {
        "ward_id",
        "ward_number",
        "ward_name",
        "zone_no",
        "centroid_lat",
        "centroid_lng",
        "population_est",
        "geometry",
    }
    assert set(gdf.columns) == expected_cols
    assert gdf.geometry.is_valid.all()
    assert gdf["ward_id"].is_unique
    assert gdf["population_est"].notna().all()
    assert (gdf["population_est"] > 0).all()

    with diseases_path.open("r", encoding="utf-8") as fh:
        diseases = json.load(fh)
    assert diseases["target_diseases"] == ["dengue", "respiratory", "waterborne"]
    assert set(diseases["diseases"].keys()) == {"dengue", "respiratory", "waterborne"}

    with adj_path.open("r", encoding="utf-8") as fh:
        adj_data = json.load(fh)
    adj = adj_data["adjacency"]
    assert len(adj) == len(gdf)
    # Every ward has >= 1 neighbor, weights sum to ~1.0, and Upper Lake cross-water edges are blocked.
    for wid, nbrs in adj.items():
        assert len(nbrs) >= 1, f"{wid} is isolated"
        assert abs(sum(n["weight"] for n in nbrs) - 1.0) < 1e-4

    bmc05_nbrs = {n["neighbor_id"] for n in adj["BMC_05"]}
    assert "BMC_26" not in bmc05_nbrs
    assert "BMC_24" not in bmc05_nbrs


def test_city_agnostic_custom_region_clean(tmp_path: Path) -> None:
    """Verify clean_wards works on an arbitrary synthetic 4-ward city with custom ID prefix."""
    seeds_root = tmp_path / "seeds" / "testcity"
    contracts_root = tmp_path / "contracts"
    seeds_root.mkdir(parents=True)

    features = []
    coords = [
        (0, (75.80, 22.70, 75.82, 22.72)),
        (1, (75.82, 22.70, 75.84, 22.72)),
        (2, (75.80, 22.72, 75.82, 22.74)),
        (3, (75.82, 22.72, 75.84, 22.74)),
    ]
    for idx, (x0, y0, x1, y1) in coords:
        poly = Polygon([(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)])
        features.append(
            {
                "type": "Feature",
                "properties": {"Ward_Number": idx + 1, "Name": f"Zone {idx + 1}", "zone": 1, "population": 15000},
                "geometry": json.loads(gpd.GeoSeries([poly]).to_json())["features"][0]["geometry"],
            }
        )
    with (seeds_root / "raw_wards.geojson").open("w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": features}, fh)

    summary = clean_and_build_contracts(
        "testcity",
        seeds_root=seeds_root.parent,
        contracts_root=contracts_root,
        id_prefix="IMC",
    )
    assert summary["ward_count"] == 4
    gdf = gpd.read_file(contracts_root / "wards.geojson")
    assert list(gdf["ward_id"]) == ["IMC_01", "IMC_02", "IMC_03", "IMC_04"]


def test_spatial_anchors_and_offline_cache_ingest(tmp_path: Path) -> None:
    wards_df = load_wards_metadata()
    anchors, assigned = cluster_ward_anchors(wards_df, n_anchors=7)
    assert 6 <= len(anchors) <= 8
    assert len(assigned) == len(wards_df)

    # Test cache write & retrieval + climatology fallback ingestion offline.
    cache = EnvCache(cache_dir=tmp_path / "cache")
    cache.put_many(
        [
            {
                "anchor_id": anchors[0].anchor_id,
                "record_date": date.today().isoformat(),
                "rainfall_mm": 12.5,
                "temp_mean_c": 27.0,
                "temp_min_c": 22.0,
                "temp_max_c": 31.0,
                "humidity_pct": 78.0,
                "pm25": 42.0,
                "pm10": 75.0,
                "aqi": compute_cpcb_aqi(42.0, 75.0),
                "source": "cached_test",
            }
        ]
    )
    assert cache.get(anchors[0].anchor_id, date.today().isoformat())["rainfall_mm"] == 12.5

    env_df, summary = run_ingestion(
        n_anchors=7,
        start_date=date.today() - timedelta(days=2),
        end_date=date.today(),
        allow_live_api=False,
        output_csv=tmp_path / "env_test.csv",
    )
    assert summary["api_calls"] == 0
    assert len(env_df) == len(wards_df) * 3
    assert {"ward_id", "record_date", "rainfall_mm", "temp_mean_c", "humidity_pct", "aqi", "pm25", "pm10"}.issubset(
        env_df.columns
    )


def test_synthetic_epidemiology_and_anti_overfitting(tmp_path: Path) -> None:
    summary = generate_dataset(output_dir=tmp_path, days=180, seed=42)
    assert summary["ward_count"] == 85
    assert summary["signals_row_count"] == 85 * 180

    sig = pd.read_parquet(tmp_path / "signals_daily.parquet")
    env = pd.read_parquet(tmp_path / "environment_daily.parquet")
    assert len(sig) == 85 * 180
    assert len(env) == 85 * 180
    assert (sig[["triage_total", "otc_paracetamol", "otc_ors", "otc_inhalers", "otc_antibiotics"]] >= 0).all().all()

    # Verify weekend reporting dip on triage_total (Sunday mean < midweek mean).
    sig["dow"] = pd.to_datetime(sig["record_date"]).dt.day_of_week
    sun_mean = sig.loc[sig["dow"] == 6, "triage_total"].mean()
    wed_mean = sig.loc[sig["dow"] == 2, "triage_total"].mean()
    assert sun_mean < wed_mean * 0.9


def test_sanitizer_adaptive_mad_and_cold_start() -> None:
    dates = pd.date_range("2026-01-01", periods=21, freq="D")
    rng = np.random.default_rng(7)
    rows = []
    # Facility P1 has 21 days of normal ~45-55 paracetamol sales.
    for dt in dates:
        rows.append(
            {
                "facility_id": "PHARM_01",
                "ward_id": "BMC_48",
                "metric": "paracetamol",
                "value": int(50 + rng.integers(-6, 7)),
                "signal_date": dt.strftime("%Y-%m-%d"),
            }
        )
    # Other established pharmacy P2 in same ward for cold-start baseline.
    for dt in dates:
        rows.append(
            {
                "facility_id": "PHARM_02",
                "ward_id": "BMC_48",
                "metric": "paracetamol",
                "value": int(48 + rng.integers(-5, 6)),
                "signal_date": dt.strftime("%Y-%m-%d"),
            }
        )
    # New pharmacy P_NEW with only 4 days of history (< 14 days -> cold-start).
    for dt in dates[-4:]:
        rows.append(
            {
                "facility_id": "PHARM_NEW",
                "ward_id": "BMC_48",
                "metric": "paracetamol",
                "value": 54,
                "signal_date": dt.strftime("%Y-%m-%d"),
            }
        )

    history_df = pd.DataFrame(rows)

    # Normal entry at established facility -> accepted.
    ok_res = sanitize_signal("PHARM_01", "BMC_48", "paracetamol", 56, history_df)
    assert ok_res["is_outlier"] is False
    assert ok_res["cold_start"] is False
    assert ok_res["method"] == "facility_rolling_mad"

    # Typo 5000 instead of 50 -> quarantined.
    typo_res = sanitize_signal("PHARM_01", "BMC_48", "paracetamol", 5000, history_df)
    assert typo_res["is_outlier"] is True
    assert "5000" in typo_res["reason"]

    # Cold-start normal entry -> accepted using ward baseline.
    cs_ok = sanitize_signal("PHARM_NEW", "BMC_48", "paracetamol", 62, history_df)
    assert cs_ok["is_outlier"] is False
    assert cs_ok["cold_start"] is True
    assert cs_ok["method"] == "ward_cold_start_mad"

    # Cold-start extreme typo -> quarantined using ward baseline.
    cs_bad = sanitize_signal("PHARM_NEW", "BMC_48", "paracetamol", 5000, history_df)
    assert cs_bad["is_outlier"] is True
    assert cs_bad["cold_start"] is True

    # Negative value -> always quarantined.
    neg_res = sanitize_signal("PHARM_01", "BMC_48", "paracetamol", -3, history_df)
    assert neg_res["is_outlier"] is True

    # Verify record_date column is also accepted for rolling windowing.
    renamed_df = history_df.rename(columns={"signal_date": "record_date"})
    ok_rec_date = sanitize_signal("PHARM_01", "BMC_48", "paracetamol", 54, renamed_df)
    assert ok_rec_date["is_outlier"] is False
    assert set(ok_rec_date.keys()) == {
        "is_outlier",
        "reason",
        "modified_z_score",
        "baseline_median",
        "baseline_mad",
        "method",
        "facility_history_count",
        "cold_start",
    }
