"""Scheduled live & historical weather + AQI ingestion pipeline.

Clusters all loaded wards from ``/contracts/wards.geojson`` into 6-8 spatial
anchor zones using K-Means, fetches daily weather (Open-Meteo) and air quality
(OpenAQ/CPCB when configured, or Open-Meteo Air Quality with Indian CPCB NAQI
calculation) for ONLY those anchor zones, caches results locally in SQLite +
JSON for rate-limit/offline resilience, assigns values to all wards, and
optionally writes into PostgreSQL ``analytics_environment_daily``.
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import requests

try:
    from .db_loader import upsert_environment_daily
    from .spatial_anchors import SpatialAnchor, cluster_ward_anchors, haversine_km, load_wards_metadata
except ImportError:
    from db_loader import upsert_environment_daily
    from spatial_anchors import SpatialAnchor, cluster_ward_anchors, haversine_km, load_wards_metadata

DEFAULT_CACHE_DIR = Path(tempfile.gettempdir()) / "healthsync_env_cache"
OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
OPEN_METEO_ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
OPEN_METEO_AQI_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
OPENAQ_V3_LOCATIONS_URL = "https://api.openaq.org/v3/locations"

# Indian CPCB National AQI breakpoints: (c_low, c_high, i_low, i_high)
_PM25_BREAKPOINTS = (
    (0.0, 30.0, 0.0, 50.0),
    (30.0, 60.0, 51.0, 100.0),
    (60.0, 90.0, 101.0, 200.0),
    (90.0, 120.0, 201.0, 300.0),
    (120.0, 250.0, 301.0, 400.0),
    (250.0, 500.0, 401.0, 500.0),
)
_PM10_BREAKPOINTS = (
    (0.0, 50.0, 0.0, 50.0),
    (50.0, 100.0, 51.0, 100.0),
    (100.0, 250.0, 101.0, 200.0),
    (250.0, 350.0, 201.0, 300.0),
    (350.0, 430.0, 301.0, 400.0),
    (430.0, 600.0, 401.0, 500.0),
)


def _sub_index(conc: float, table: tuple[tuple[float, float, float, float], ...]) -> float:
    """Linear piecewise interpolation for Indian CPCB NAQI sub-index."""
    val = max(0.0, float(conc))
    for c_lo, c_hi, i_lo, i_hi in table:
        if val <= c_hi:
            return i_lo + ((i_hi - i_lo) / (c_hi - c_lo)) * (val - c_lo)
    return 500.0


def compute_cpcb_aqi(pm25: float | None, pm10: float | None) -> float:
    """Compute Indian CPCB-compliant AQI (0-500) from PM2.5 and PM10 concentrations."""
    sub_indices: list[float] = []
    if pm25 is not None and np.isfinite(pm25):
        sub_indices.append(_sub_index(pm25, _PM25_BREAKPOINTS))
    if pm10 is not None and np.isfinite(pm10):
        sub_indices.append(_sub_index(pm10, _PM10_BREAKPOINTS))
    if not sub_indices:
        return 85.0
    return round(float(max(sub_indices)), 1)


class EnvCache:
    """SQLite + JSON backup cache for anchor-level weather and AQI records."""

    def __init__(self, cache_dir: Path | None = None) -> None:
        self.cache_dir = cache_dir or DEFAULT_CACHE_DIR
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.cache_dir / "env_cache.sqlite"
        self.json_path = self.cache_dir / "env_cache_snapshot.json"
        self._init_db()

    def _init_db(self) -> None:
        with sqlite3.connect(self.db_path) as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS anchor_env_cache (
                    anchor_id TEXT NOT NULL,
                    record_date TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    fetched_at TEXT NOT NULL,
                    PRIMARY KEY (anchor_id, record_date)
                )
                """
            )
            conn.commit()

    def put_many(self, rows: list[dict[str, Any]]) -> None:
        if not rows:
            return
        now_iso = datetime.now(timezone.utc).isoformat()
        with sqlite3.connect(self.db_path) as conn:
            conn.executemany(
                """
                INSERT INTO anchor_env_cache (anchor_id, record_date, payload_json, fetched_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(anchor_id, record_date) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    fetched_at = excluded.fetched_at
                """,
                [
                    (
                        str(r["anchor_id"]),
                        str(r["record_date"]),
                        json.dumps(r),
                        now_iso,
                    )
                    for r in rows
                ],
            )
            conn.commit()
        self._write_json_snapshot()

    def get(self, anchor_id: str, record_date: str) -> dict[str, Any] | None:
        with sqlite3.connect(self.db_path) as conn:
            cur = conn.execute(
                "SELECT payload_json FROM anchor_env_cache WHERE anchor_id = ? AND record_date = ?",
                (anchor_id, record_date),
            )
            row = cur.fetchone()
            if row:
                return json.loads(row[0])
            cur = conn.execute(
                """
                SELECT payload_json FROM anchor_env_cache
                WHERE anchor_id = ?
                ORDER BY ABS(julianday(record_date) - julianday(?)) ASC
                LIMIT 1
                """,
                (anchor_id, record_date),
            )
            nearest = cur.fetchone()
            if nearest:
                payload = json.loads(nearest[0])
                payload["record_date"] = record_date
                payload["source"] = f"{payload.get('source', 'cache')}_stale_fallback"
                return payload
        return None

    def _write_json_snapshot(self) -> None:
        with sqlite3.connect(self.db_path) as conn:
            cur = conn.execute(
                "SELECT anchor_id, record_date, payload_json FROM anchor_env_cache ORDER BY record_date, anchor_id"
            )
            snapshot = [json.loads(r[2]) for r in cur.fetchall()]
        with self.json_path.open("w", encoding="utf-8") as fh:
            json.dump(snapshot, fh, indent=2)


def _fetch_open_meteo_weather(
    anchor: SpatialAnchor,
    start_date: date,
    end_date: date,
    timeout: float = 15.0,
) -> dict[str, dict[str, float]]:
    """Fetch daily precipitation, temperature, and humidity from Open-Meteo for one anchor."""
    today = date.today()
    use_archive = end_date <= (today - timedelta(days=5))
    url = OPEN_METEO_ARCHIVE_URL if use_archive else OPEN_METEO_FORECAST_URL
    params = {
        "latitude": anchor.lat,
        "longitude": anchor.lng,
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "daily": ",".join(
            [
                "precipitation_sum",
                "temperature_2m_mean",
                "temperature_2m_min",
                "temperature_2m_max",
                "relative_humidity_2m_mean",
            ]
        ),
        "timezone": "Asia/Kolkata",
    }
    resp = requests.get(url, params=params, timeout=timeout)
    resp.raise_for_status()
    daily = resp.json().get("daily") or {}
    dates = daily.get("time") or []
    result: dict[str, dict[str, float]] = {}

    for idx, dt_str in enumerate(dates):
        rain = _safe_idx(daily.get("precipitation_sum"), idx, 0.0)
        t_mean = _safe_idx(daily.get("temperature_2m_mean"), idx, 26.0)
        t_min = _safe_idx(daily.get("temperature_2m_min"), idx, t_mean - 5.0)
        t_max = _safe_idx(daily.get("temperature_2m_max"), idx, t_mean + 5.0)
        hum = _safe_idx(daily.get("relative_humidity_2m_mean"), idx, 55.0)
        result[dt_str] = {
            "rainfall_mm": round(max(0.0, rain), 2),
            "temp_mean_c": round(t_mean, 2),
            "temp_min_c": round(t_min, 2),
            "temp_max_c": round(t_max, 2),
            "humidity_pct": round(float(np.clip(hum, 5.0, 100.0)), 2),
        }
    return result


def _fetch_openaq_v3_latest(anchor: SpatialAnchor, api_key: str, timeout: float = 12.0) -> dict[str, float] | None:
    """Optionally query OpenAQ v3 near an anchor if OPENAQ_API_KEY is configured."""
    headers = {"X-API-Key": api_key}
    params = {
        "coordinates": f"{anchor.lat},{anchor.lng}",
        "radius": 25000,
        "limit": 3,
    }
    resp = requests.get(OPENAQ_V3_LOCATIONS_URL, params=params, headers=headers, timeout=timeout)
    resp.raise_for_status()
    results = resp.json().get("results") or []
    pm25_vals: list[float] = []
    pm10_vals: list[float] = []
    for loc in results:
        for sensor in loc.get("sensors", []):
            param_name = (sensor.get("parameter") or {}).get("name", "").lower()
            latest = (sensor.get("latest") or {}).get("value")
            if latest is None:
                continue
            if param_name == "pm25":
                pm25_vals.append(float(latest))
            elif param_name == "pm10":
                pm10_vals.append(float(latest))
    if not pm25_vals and not pm10_vals:
        return None
    pm25 = float(np.mean(pm25_vals)) if pm25_vals else None
    pm10 = float(np.mean(pm10_vals)) if pm10_vals else None
    return {
        "pm25": round(pm25 if pm25 is not None else (pm10 or 50.0) * 0.55, 2),
        "pm10": round(pm10 if pm10 is not None else (pm25 or 35.0) * 1.65, 2),
    }


def _fetch_open_meteo_aqi(
    anchor: SpatialAnchor,
    start_date: date,
    end_date: date,
    timeout: float = 15.0,
) -> dict[str, dict[str, float]]:
    """Fetch hourly PM2.5/PM10 from Open-Meteo Air Quality API and aggregate to daily."""
    params = {
        "latitude": anchor.lat,
        "longitude": anchor.lng,
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "hourly": "pm2_5,pm10,us_aqi",
        "timezone": "Asia/Kolkata",
    }
    resp = requests.get(OPEN_METEO_AQI_URL, params=params, timeout=timeout)
    resp.raise_for_status()
    hourly = resp.json().get("hourly") or {}
    times = hourly.get("time") or []
    pm25_arr = hourly.get("pm2_5") or []
    pm10_arr = hourly.get("pm10") or []

    grouped: dict[str, dict[str, list[float]]] = {}
    for idx, ts in enumerate(times):
        dt_str = str(ts)[:10]
        bucket = grouped.setdefault(dt_str, {"pm25": [], "pm10": []})
        if idx < len(pm25_arr) and pm25_arr[idx] is not None:
            bucket["pm25"].append(float(pm25_arr[idx]))
        if idx < len(pm10_arr) and pm10_arr[idx] is not None:
            bucket["pm10"].append(float(pm10_arr[idx]))

    out: dict[str, dict[str, float]] = {}
    for dt_str, vals in grouped.items():
        pm25 = float(np.mean(vals["pm25"])) if vals["pm25"] else 35.0
        pm10 = float(np.mean(vals["pm10"])) if vals["pm10"] else 68.0
        out[dt_str] = {
            "pm25": round(max(0.0, pm25), 2),
            "pm10": round(max(0.0, pm10), 2),
            "aqi": compute_cpcb_aqi(pm25, pm10),
        }
    return out


def _safe_idx(values: list[Any] | None, idx: int, default: float) -> float:
    if not values or idx >= len(values) or values[idx] is None:
        return default
    return float(values[idx])


def _seasonal_climatology_fallback(anchor: SpatialAnchor, dt: date) -> dict[str, Any]:
    """Deterministic seasonal fallback if both live APIs and cache are unavailable."""
    doy = dt.timetuple().tm_yday
    # Indian monsoon peaks around July-Aug (doy ~200-230); winter AQI peaks Dec-Jan.
    monsoon_pulse = max(0.0, np.sin(2.0 * np.pi * (doy - 140) / 365.0))
    winter_factor = 0.5 * (1.0 + np.cos(2.0 * np.pi * (doy - 10) / 365.0))
    temp_mean = 25.0 + 9.0 * np.sin(2.0 * np.pi * (doy - 80) / 365.0)
    rain = round(14.0 * (monsoon_pulse ** 2), 2) if 160 <= doy <= 275 else 0.0
    humidity = round(42.0 + 42.0 * monsoon_pulse, 2)
    pm25 = round(28.0 + 58.0 * winter_factor, 2)
    pm10 = round(pm25 * 1.75, 2)
    return {
        "anchor_id": anchor.anchor_id,
        "record_date": dt.isoformat(),
        "rainfall_mm": rain,
        "temp_mean_c": round(float(temp_mean), 2),
        "temp_min_c": round(float(temp_mean - 6.0), 2),
        "temp_max_c": round(float(temp_mean + 6.0), 2),
        "humidity_pct": humidity,
        "pm25": pm25,
        "pm10": pm10,
        "aqi": compute_cpcb_aqi(pm25, pm10),
        "source": "climatology_fallback",
    }


def fetch_anchor_environment(
    anchors: list[SpatialAnchor],
    start_date: date,
    end_date: date,
    *,
    cache: EnvCache | None = None,
    allow_live_api: bool = True,
) -> tuple[pd.DataFrame, dict[str, int]]:
    """Fetch or load daily weather + AQI for the 6-8 anchor zones only.

    Returns:
        (anchor_df, stats_dict) where ``stats_dict`` records ``api_calls`` made.
    """
    cache_obj = cache or EnvCache()
    openaq_key = os.getenv("OPENAQ_API_KEY", "").strip()
    date_list = [start_date + timedelta(days=i) for i in range((end_date - start_date).days + 1)]
    today_iso = date.today().isoformat()

    api_calls = 0
    cache_hits = 0
    fallback_hits = 0
    anchor_rows: list[dict[str, Any]] = []

    for anchor in anchors:
        weather_by_date: dict[str, dict[str, float]] = {}
        aqi_by_date: dict[str, dict[str, float]] = {}

        if allow_live_api:
            try:
                api_calls += 1
                weather_by_date = _fetch_open_meteo_weather(anchor, start_date, end_date)
            except Exception:
                weather_by_date = {}

            try:
                api_calls += 1
                aqi_by_date = _fetch_open_meteo_aqi(anchor, start_date, end_date)
            except Exception:
                aqi_by_date = {}

            # Blend latest OpenAQ reading for today if API key is provided.
            if openaq_key and today_iso in [d.isoformat() for d in date_list]:
                try:
                    api_calls += 1
                    openaq_latest = _fetch_openaq_v3_latest(anchor, openaq_key)
                    if openaq_latest:
                        aqi_by_date[today_iso] = {
                            "pm25": openaq_latest["pm25"],
                            "pm10": openaq_latest["pm10"],
                            "aqi": compute_cpcb_aqi(openaq_latest["pm25"], openaq_latest["pm10"]),
                        }
                except Exception:
                    pass

        newly_fetched: list[dict[str, Any]] = []
        for dt in date_list:
            dt_iso = dt.isoformat()
            w = weather_by_date.get(dt_iso)
            a = aqi_by_date.get(dt_iso)
            if w is not None and a is not None:
                rec = {
                    "anchor_id": anchor.anchor_id,
                    "record_date": dt_iso,
                    **w,
                    **a,
                    "source": "open_meteo_live",
                }
                newly_fetched.append(rec)
                anchor_rows.append(rec)
                continue

            cached = cache_obj.get(anchor.anchor_id, dt_iso)
            if cached is not None:
                if w is not None:
                    cached.update(w)
                if a is not None:
                    cached.update(a)
                cache_hits += 1
                anchor_rows.append(cached)
            else:
                fallback_hits += 1
                anchor_rows.append(_seasonal_climatology_fallback(anchor, dt))

        if newly_fetched:
            cache_obj.put_many(newly_fetched)

    stats = {
        "anchor_count": len(anchors),
        "api_calls": api_calls,
        "cache_hits": cache_hits,
        "fallback_hits": fallback_hits,
    }
    return pd.DataFrame(anchor_rows), stats


def assign_anchors_to_wards(
    anchor_env_df: pd.DataFrame,
    wards_assigned_df: pd.DataFrame,
    anchors: list[SpatialAnchor],
    *,
    method: str = "nearest",
) -> pd.DataFrame:
    """Interpolate or assign anchor-zone weather + AQI to every ward."""
    if method == "nearest":
        merged = wards_assigned_df[["ward_id", "anchor_id"]].merge(
            anchor_env_df,
            on="anchor_id",
            how="inner",
        )
        cols = [
            "ward_id",
            "record_date",
            "rainfall_mm",
            "temp_mean_c",
            "temp_min_c",
            "temp_max_c",
            "humidity_pct",
            "aqi",
            "pm25",
            "pm10",
            "anchor_id",
            "source",
        ]
        return merged[cols].sort_values(["record_date", "ward_id"]).reset_index(drop=True)

    # Inverse-distance weighted (IDW) interpolation across spatial anchors.
    anchor_map = {a.anchor_id: a for a in anchors}
    numeric_cols = ["rainfall_mm", "temp_mean_c", "temp_min_c", "temp_max_c", "humidity_pct", "aqi", "pm25", "pm10"]
    ward_weights: dict[str, list[tuple[str, float]]] = {}
    for row in wards_assigned_df.itertuples(index=False):
        weights: list[tuple[str, float]] = []
        for aid, anc in anchor_map.items():
            d_km = max(haversine_km(row.centroid_lat, row.centroid_lng, anc.lat, anc.lng), 0.25)
            weights.append((aid, 1.0 / (d_km ** 2)))
        total_w = sum(w for _, w in weights)
        ward_weights[row.ward_id] = [(aid, w / total_w) for aid, w in weights]

    out_rows: list[dict[str, Any]] = []
    for dt_str, grp in anchor_env_df.groupby("record_date"):
        by_anchor = grp.set_index("anchor_id")
        for row in wards_assigned_df.itertuples(index=False):
            rec: dict[str, Any] = {
                "ward_id": row.ward_id,
                "record_date": dt_str,
                "anchor_id": row.anchor_id,
                "source": "idw_interpolated",
            }
            for col in numeric_cols:
                rec[col] = round(
                    sum(float(by_anchor.loc[aid, col]) * w for aid, w in ward_weights[row.ward_id] if aid in by_anchor.index),
                    2,
                )
            out_rows.append(rec)

    return pd.DataFrame(out_rows).sort_values(["record_date", "ward_id"]).reset_index(drop=True)


def run_ingestion(
    *,
    wards_path: Path | None = None,
    n_anchors: int = 7,
    start_date: date | None = None,
    end_date: date | None = None,
    interpolation: str = "nearest",
    allow_live_api: bool = True,
    write_db: bool = False,
    init_schema: bool = False,
    output_csv: Path | None = None,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Run one end-to-end anchor-clustered weather + AQI ingestion pass."""
    end_dt = end_date or date.today()
    start_dt = start_date or (end_dt - timedelta(days=6))

    wards_df = load_wards_metadata(wards_path)
    anchors, assigned_wards = cluster_ward_anchors(wards_df, n_anchors=n_anchors)
    anchor_env_df, fetch_stats = fetch_anchor_environment(
        anchors,
        start_dt,
        end_dt,
        allow_live_api=allow_live_api,
    )
    ward_env_df = assign_anchors_to_wards(anchor_env_df, assigned_wards, anchors, method=interpolation)

    db_rows = 0
    if write_db:
        db_rows = upsert_environment_daily(ward_env_df, init_schema=init_schema)

    if output_csv is not None:
        output_csv.parent.mkdir(parents=True, exist_ok=True)
        ward_env_df.to_csv(output_csv, index=False)

    summary = {
        "ward_count": int(len(wards_df)),
        "date_range": [start_dt.isoformat(), end_dt.isoformat()],
        "row_count": int(len(ward_env_df)),
        "db_rows_upserted": int(db_rows),
        "anchors": [a.__dict__ for a in anchors],
        **fetch_stats,
    }
    return ward_env_df, summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Clustered weather & AQI ingestion pipeline.")
    parser.add_argument("--n-anchors", type=int, default=7, help="Number of K-Means spatial anchors (6-8)")
    parser.add_argument("--days", type=int, default=7, help="Number of trailing days to fetch")
    parser.add_argument("--interpolation", choices=("nearest", "idw"), default="nearest")
    parser.add_argument("--offline-only", action="store_true", help="Skip live HTTP calls and test cache/fallback")
    parser.add_argument("--write-db", action="store_true", help="Upsert rows into PostgreSQL analytics_environment_daily")
    parser.add_argument("--init-schema", action="store_true", help="Create PostgreSQL table if missing before loading")
    parser.add_argument("--output-csv", type=Path, default=None, help="Optional CSV output path")
    args = parser.parse_args()

    end_dt = date.today()
    start_dt = end_dt - timedelta(days=max(args.days - 1, 0))
    _, summary = run_ingestion(
        n_anchors=args.n_anchors,
        start_date=start_dt,
        end_date=end_dt,
        interpolation=args.interpolation,
        allow_live_api=not args.offline_only,
        write_db=args.write_db,
        init_schema=args.init_schema,
        output_csv=args.output_csv,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
