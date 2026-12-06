"""Seeded 24-month epidemiological synthetic data generator.

Dynamically loads all wards from ``/contracts/wards.geojson`` and spatial
weights from ``/contracts/ward_adjacency.json`` (zero hardcoded city names or
ward counts). Simulates 730 days of weather/AQI-driven, spatially coupled
disease incidence across ``dengue``, ``respiratory``, and ``waterborne`` with:
  - Rainfall-to-dengue lag (5-10 days) and monsoon waterborne spikes (1-4 days)
  - AQI-to-respiratory lag (1-3 days) and cool-weather forcing
  - Weighted neighbor spatial spillover (2-4 days) along ``ward_adjacency.json``
  - Stochastic localized outbreak shocks, AR(1) + Gamma-Poisson overdispersion
  - 1-2 day reporting delays, weekend reporting dips, and population scaling

Exports CSV + Parquet for Member 2's ML training and optionally loads
PostgreSQL ``analytics_signals_daily`` and ``analytics_environment_daily``.
"""

from __future__ import annotations

import argparse
import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

try:
    from .db_loader import upsert_environment_daily, upsert_signals_daily
    from .spatial_anchors import cluster_ward_anchors, load_wards_metadata
    from .weather_aqi_ingest import assign_anchors_to_wards, compute_cpcb_aqi, fetch_anchor_environment
except ImportError:
    from db_loader import upsert_environment_daily, upsert_signals_daily
    from spatial_anchors import cluster_ward_anchors, load_wards_metadata
    from weather_aqi_ingest import assign_anchors_to_wards, compute_cpcb_aqi, fetch_anchor_environment

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_WARDS_PATH = REPO_ROOT / "contracts" / "wards.geojson"
DEFAULT_ADJ_PATH = REPO_ROOT / "contracts" / "ward_adjacency.json"
DEFAULT_OUTPUT_DIR = Path(__file__).resolve().parent / "generated"

DISEASES = ("dengue", "respiratory", "waterborne")


def _load_adjacency_matrix(
    adj_path: Path,
    ward_ids: list[str],
) -> np.ndarray:
    """Build dense row-normalized neighbor weight matrix W (N x N) from ward_adjacency.json."""
    if not adj_path.exists():
        raise FileNotFoundError(f"Adjacency contract not found: {adj_path}")
    with adj_path.open("r", encoding="utf-8") as fh:
        payload = json.load(fh)

    adj_dict = payload.get("adjacency") or {}
    idx_map = {wid: idx for idx, wid in enumerate(ward_ids)}
    n = len(ward_ids)
    w_mat = np.zeros((n, n), dtype=np.float64)

    for wid, neighbors in adj_dict.items():
        if wid not in idx_map:
            continue
        i = idx_map[wid]
        for nbr in neighbors:
            nid = str(nbr["neighbor_id"])
            if nid in idx_map:
                j = idx_map[nid]
                w_mat[i, j] = float(nbr["weight"])
    return w_mat


def _generate_anchor_weather_aqi(
    anchors: list[Any],
    dates: list[date],
    rng: np.random.Generator,
) -> pd.DataFrame:
    """Generate realistic multi-year Indian meteorological & AQI series per anchor zone."""
    t_len = len(dates)
    doy = np.array([d.timetuple().tm_yday for d in dates], dtype=np.float64)
    rows: list[dict[str, Any]] = []

    # Shared synoptic regional weather pattern + anchor-specific microclimate noise.
    base_temp = 26.5 + 8.5 * np.sin(2.0 * np.pi * (doy - 95.0) / 365.0)
    # Monsoon probability envelope (June-Sept, peaking July-Aug).
    monsoon_env = np.clip(np.exp(-0.5 * ((doy - 210.0) / 36.0) ** 2), 0.0, 1.0)
    winter_env = np.clip(np.exp(-0.5 * (((doy - 10.0 + 182.5) % 365.0 - 182.5) / 48.0) ** 2), 0.0, 1.0)

    # Synoptic rain episode state (Markov-like wet/dry spells).
    wet_state = np.zeros(t_len, dtype=np.float64)
    aqi_synoptic = np.zeros(t_len, dtype=np.float64)
    ar_rain = 0.0
    ar_aqi = 0.0
    for t in range(t_len):
        ar_rain = 0.65 * ar_rain + rng.normal(0.0, 0.7)
        wet_state[t] = max(0.0, monsoon_env[t] * (1.2 + ar_rain))
        ar_aqi = 0.78 * ar_aqi + rng.normal(0.0, 14.0)
        rain_washout = -18.0 if wet_state[t] > 0.8 else 0.0
        aqi_synoptic[t] = max(25.0, 62.0 + 125.0 * winter_env[t] + ar_aqi + rain_washout)

    for anc in anchors:
        # Subtle spatial gradient across anchors.
        anc_rain_mult = rng.uniform(0.88, 1.14)
        anc_aqi_offset = rng.normal(0.0, 14.0)
        anc_temp_offset = rng.normal(0.0, 0.6)

        for t, dt in enumerate(dates):
            # Zero-inflated Gamma rainfall.
            rain_prob = np.clip(0.04 + 0.62 * monsoon_env[t] * min(wet_state[t], 1.5), 0.02, 0.85)
            if rng.random() < rain_prob:
                rain_mm = float(rng.gamma(shape=1.35, scale=11.0 * max(monsoon_env[t], 0.25)) * anc_rain_mult)
            else:
                rain_mm = 0.0

            t_mean = float(base_temp[t] + anc_temp_offset - 0.12 * min(rain_mm, 30.0) + rng.normal(0.0, 1.6))
            diurnal = float(rng.uniform(4.2, 7.5) * (0.65 if rain_mm > 2.0 else 1.0))
            t_min = t_mean - diurnal
            t_max = t_mean + diurnal

            humidity = float(
                np.clip(
                    40.0 + 44.0 * monsoon_env[t] + 0.85 * min(rain_mm, 25.0) + rng.normal(0.0, 6.0),
                    15.0,
                    98.0,
                )
            )
            pm25 = float(
                np.clip(
                    (aqi_synoptic[t] + anc_aqi_offset) * 0.48 - 0.35 * min(rain_mm, 20.0) + rng.normal(0.0, 6.5),
                    8.0,
                    280.0,
                )
            )
            pm10 = float(np.clip(pm25 * rng.uniform(1.55, 2.05) + rng.normal(0.0, 8.0), 15.0, 460.0))
            aqi = compute_cpcb_aqi(pm25, pm10)

            rows.append(
                {
                    "anchor_id": anc.anchor_id,
                    "record_date": dt.isoformat(),
                    "rainfall_mm": round(rain_mm, 2),
                    "temp_mean_c": round(t_mean, 2),
                    "temp_min_c": round(t_min, 2),
                    "temp_max_c": round(t_max, 2),
                    "humidity_pct": round(humidity, 2),
                    "pm25": round(pm25, 2),
                    "pm10": round(pm10, 2),
                    "aqi": aqi,
                    "source": "synthetic_regional_meteo",
                }
            )
    return pd.DataFrame(rows)


def _convolve_lags(arr: np.ndarray, weights: list[float], lag_start: int) -> np.ndarray:
    """Compute causal lagged weighted sum along axis=0 (time)."""
    t_len, n_wards = arr.shape
    out = np.zeros((t_len, n_wards), dtype=np.float64)
    for k, w in enumerate(weights):
        lag = lag_start + k
        if lag < t_len:
            out[lag:, :] += w * arr[:-lag, :]
    return out


def _apply_reporting_delay(arr: np.ndarray, delay_weights: tuple[float, ...]) -> np.ndarray:
    """Distribute true incidence into observed counts across 0-2 day reporting delays."""
    t_len, n_wards = arr.shape
    out = np.zeros((t_len, n_wards), dtype=np.float64)
    for lag, w in enumerate(delay_weights):
        if lag == 0:
            out += w * arr
        elif lag < t_len:
            out[lag:, :] += w * arr[:-lag, :]
    return out


def generate_dataset(
    *,
    wards_path: Path | None = None,
    adj_path: Path | None = None,
    output_dir: Path | None = None,
    days: int = 730,
    end_date: date | None = None,
    seed: int = 42,
    env_source: str = "synthetic",
    n_anchors: int = 7,
    write_db: bool = False,
    init_schema: bool = False,
) -> dict[str, Any]:
    """Generate 24-month ward-level signals and environment data, export CSV/Parquet."""
    rng = np.random.default_rng(seed)
    wards_df = load_wards_metadata(wards_path or DEFAULT_WARDS_PATH)
    ward_ids = wards_df["ward_id"].tolist()
    n_wards = len(ward_ids)
    w_mat = _load_adjacency_matrix(adj_path or DEFAULT_ADJ_PATH, ward_ids)

    end_dt = end_date or (date.today() - timedelta(days=1))
    start_dt = end_dt - timedelta(days=days - 1)
    dates = [start_dt + timedelta(days=i) for i in range(days)]

    anchors, assigned_wards = cluster_ward_anchors(wards_df, n_anchors=n_anchors, random_state=seed)

    if env_source == "live":
        anchor_env_df, _ = fetch_anchor_environment(anchors, start_dt, end_dt, allow_live_api=True)
    elif env_source == "auto":
        anchor_env_df, fetch_stats = fetch_anchor_environment(anchors, start_dt, end_dt, allow_live_api=True)
        # If live API didn't cover the full history cleanly, use synthetic regional meteo.
        if anchor_env_df["source"].str.contains("fallback").mean() > 0.5:
            anchor_env_df = _generate_anchor_weather_aqi(anchors, dates, rng)
    else:
        anchor_env_df = _generate_anchor_weather_aqi(anchors, dates, rng)

    env_df = assign_anchors_to_wards(anchor_env_df, assigned_wards, anchors, method="nearest")

    # Pivot environmental drivers into (T x N_wards) matrices aligned to dates & ward_ids.
    date_strs = [d.isoformat() for d in dates]
    rain_m = env_df.pivot(index="record_date", columns="ward_id", values="rainfall_mm").loc[date_strs, ward_ids].to_numpy()
    temp_mean_m = env_df.pivot(index="record_date", columns="ward_id", values="temp_mean_c").loc[date_strs, ward_ids].to_numpy()
    temp_min_m = env_df.pivot(index="record_date", columns="ward_id", values="temp_min_c").loc[date_strs, ward_ids].to_numpy()
    hum_m = env_df.pivot(index="record_date", columns="ward_id", values="humidity_pct").loc[date_strs, ward_ids].to_numpy()
    aqi_m = env_df.pivot(index="record_date", columns="ward_id", values="aqi").loc[date_strs, ward_ids].to_numpy()

    pop = wards_df["population_est"].to_numpy(dtype=np.float64)
    pop_scale = (pop / np.mean(pop))[None, :]  # (1, N)

    # Heterogeneous ward-level vulnerability per disease (LogNormal).
    vuln_dengue = rng.lognormal(mean=0.0, sigma=0.28, size=(1, n_wards))
    vuln_resp = rng.lognormal(mean=0.0, sigma=0.24, size=(1, n_wards))
    vuln_water = rng.lognormal(mean=0.0, sigma=0.30, size=(1, n_wards))

    # Lagged environmental forcings:
    # 1) Dengue: rainfall lagged 5-10 days + warm humid breeding conditions.
    rain_dengue_lag = _convolve_lags(np.log1p(rain_m), [0.12, 0.18, 0.24, 0.22, 0.14, 0.10], lag_start=5)
    hum_dengue_lag = _convolve_lags(np.clip((hum_m - 52.0) / 35.0, 0.0, 1.2), [0.2, 0.3, 0.3, 0.2], lag_start=5)
    temp_dengue_suit = np.exp(-0.5 * ((temp_mean_m - 27.5) / 4.8) ** 2)
    dengue_env_force = 0.55 + 2.85 * rain_dengue_lag * temp_dengue_suit * (0.4 + 0.8 * hum_dengue_lag)

    # 2) Waterborne: rainfall runoff lagged 1-4 days + summer heat risk.
    rain_water_lag = _convolve_lags(np.log1p(rain_m), [0.30, 0.35, 0.22, 0.13], lag_start=1)
    heat_water = np.clip((temp_mean_m - 29.0) / 10.0, 0.0, 1.0)
    water_env_force = 0.85 + 1.95 * rain_water_lag + 0.65 * heat_water

    # 3) Respiratory: AQI lagged 1-3 days + cool temperature risk.
    aqi_resp_lag = _convolve_lags(np.clip((aqi_m - 60.0) / 120.0, 0.0, 2.5), [0.45, 0.35, 0.20], lag_start=1)
    cold_resp_lag = _convolve_lags(np.clip((18.0 - temp_min_m) / 9.0, 0.0, 1.3), [0.40, 0.35, 0.25], lag_start=1)
    resp_env_force = 1.25 + 2.40 * aqi_resp_lag + 1.10 * cold_resp_lag

    # Occasional localized stochastic outbreak shocks (e.g., local cluster events).
    shock = {d: np.zeros((days, n_wards), dtype=np.float64) for d in DISEASES}
    for d in DISEASES:
        n_events = rng.integers(14, 24)
        for _ in range(n_events):
            t0 = int(rng.integers(14, days - 21))
            w0 = int(rng.integers(0, n_wards))
            amp = float(rng.uniform(3.5, 9.0))
            dur = int(rng.integers(6, 15))
            for k in range(dur):
                if t0 + k < days:
                    shock[d][t0 + k, w0] += amp * np.exp(-0.5 * ((k - dur / 3.0) / (dur / 3.0)) ** 2)

    # Step through time to simulate true daily incidence with spatial spillover (lags 2-4 days)
    # and AR(1) Gaussian log-noise + Gamma-Poisson overdispersion.
    cases = {d: np.zeros((days, n_wards), dtype=np.float64) for d in DISEASES}
    ar_noise = {d: np.zeros(n_wards, dtype=np.float64) for d in DISEASES}

    spill_weights = (0.25, 0.50, 0.25)  # lags t-2, t-3, t-4
    spill_beta = {"dengue": 0.26, "respiratory": 0.22, "waterborne": 0.24}

    for t in range(days):
        for d, force_m, vuln in (
            ("dengue", dengue_env_force, vuln_dengue),
            ("respiratory", resp_env_force, vuln_resp),
            ("waterborne", water_env_force, vuln_water),
        ):
            ar_noise[d] = 0.55 * ar_noise[d] + rng.normal(0.0, 0.22, size=n_wards)
            noise_mult = np.exp(np.clip(ar_noise[d], -0.8, 0.9))

            spillover = np.zeros(n_wards, dtype=np.float64)
            for idx_k, sw in enumerate(spill_weights):
                lag = 2 + idx_k
                if t - lag >= 0:
                    spillover += sw * (w_mat @ cases[d][t - lag, :])

            expected_lambda = (
                force_m[t, :] * pop_scale[0, :] * vuln[0, :] * noise_mult
                + shock[d][t, :]
                + spill_beta[d] * spillover
            )
            expected_lambda = np.clip(expected_lambda, 0.05, 160.0)

            # Negative Binomial via Gamma-Poisson mixture (overdispersion k=6.0).
            gamma_rate = rng.gamma(shape=6.0, scale=expected_lambda / 6.0)
            cases[d][t, :] = rng.poisson(lam=np.clip(gamma_rate, 0.0, 300.0))

    # Apply 1-2 day reporting delays + weekday reporting dips.
    weekdays = np.array([d.weekday() for d in dates])  # Mon=0 .. Sun=6
    clinic_dow_factor = np.ones(days, dtype=np.float64)
    clinic_dow_factor[weekdays == 5] = 0.83  # Saturday dip
    clinic_dow_factor[weekdays == 6] = 0.68  # Sunday dip
    clinic_dow_factor[weekdays == 0] = 1.13  # Monday catch-up

    pharmacy_dow_factor = np.ones(days, dtype=np.float64)
    pharmacy_dow_factor[weekdays == 5] = 0.94
    pharmacy_dow_factor[weekdays == 6] = 0.87
    pharmacy_dow_factor[weekdays == 0] = 1.05

    delayed_dengue = _apply_reporting_delay(cases["dengue"], (0.58, 0.30, 0.12)) * clinic_dow_factor[:, None]
    delayed_resp = _apply_reporting_delay(cases["respiratory"], (0.60, 0.28, 0.12)) * clinic_dow_factor[:, None]
    delayed_water = _apply_reporting_delay(cases["waterborne"], (0.62, 0.28, 0.10)) * clinic_dow_factor[:, None]

    # Observed surveillance signals (with realistic observation noise).
    triage_dengue = rng.poisson(np.clip(delayed_dengue * 0.72 + 0.3 * pop_scale, 0.0, 200.0))
    triage_resp = rng.poisson(np.clip(delayed_resp * 0.68 + 0.6 * pop_scale, 0.0, 200.0))
    triage_water = rng.poisson(np.clip(delayed_water * 0.70 + 0.4 * pop_scale, 0.0, 200.0))
    triage_total = triage_dengue + triage_resp + triage_water

    # Pharmacy OTC sales (delayed 0-1 days, smaller weekend dip).
    pharm_dengue = _apply_reporting_delay(cases["dengue"], (0.72, 0.28)) * pharmacy_dow_factor[:, None]
    pharm_resp = _apply_reporting_delay(cases["respiratory"], (0.75, 0.25)) * pharmacy_dow_factor[:, None]
    pharm_water = _apply_reporting_delay(cases["waterborne"], (0.76, 0.24)) * pharmacy_dow_factor[:, None]

    otc_paracetamol = rng.poisson(
        np.clip((18.0 * pop_scale) + 4.8 * pharm_dengue + 2.6 * pharm_resp + 2.1 * pharm_water, 1.0, 600.0)
    )
    otc_ors = rng.poisson(np.clip((7.0 * pop_scale) + 5.2 * pharm_water + 1.1 * pharm_dengue, 0.0, 400.0))
    otc_inhalers = rng.poisson(np.clip((4.5 * pop_scale) + 2.4 * pharm_resp, 0.0, 300.0))
    otc_antibiotics = rng.poisson(np.clip((6.0 * pop_scale) + 1.9 * pharm_resp + 1.6 * pharm_water, 0.0, 300.0))

    # Diagnostic lab positivity counts.
    lab_pos_dengue = rng.poisson(np.clip(delayed_dengue * 0.32, 0.0, 120.0))
    lab_pos_resp = rng.poisson(np.clip(delayed_resp * 0.22, 0.0, 120.0))
    lab_pos_water = rng.poisson(np.clip(delayed_water * 0.26, 0.0, 120.0))
    lab_neg_bg = rng.poisson(np.clip(4.5 * pop_scale * clinic_dow_factor[:, None], 0.0, 100.0))
    lab_tests_total = lab_pos_dengue + lab_pos_resp + lab_pos_water + lab_neg_bg

    # Hospital admissions.
    hosp_dengue = rng.poisson(np.clip(_apply_reporting_delay(cases["dengue"], (0.40, 0.40, 0.20)) * 0.14, 0.0, 60.0))
    hosp_resp = rng.poisson(np.clip(_apply_reporting_delay(cases["respiratory"], (0.45, 0.35, 0.20)) * 0.10, 0.0, 60.0))
    hosp_water = rng.poisson(np.clip(_apply_reporting_delay(cases["waterborne"], (0.50, 0.35, 0.15)) * 0.11, 0.0, 60.0))
    hosp_total = hosp_dengue + hosp_resp + hosp_water

    # Assemble long panel DataFrame (T * N_wards rows).
    grid_dates = np.repeat(date_strs, n_wards)
    grid_wards = np.tile(ward_ids, days)

    signals_df = pd.DataFrame(
        {
            "ward_id": grid_wards,
            "record_date": grid_dates,
            "triage_dengue": triage_dengue.ravel().astype(int),
            "triage_respiratory": triage_resp.ravel().astype(int),
            "triage_waterborne": triage_water.ravel().astype(int),
            "triage_total": triage_total.ravel().astype(int),
            "otc_paracetamol": otc_paracetamol.ravel().astype(int),
            "otc_ors": otc_ors.ravel().astype(int),
            "otc_inhalers": otc_inhalers.ravel().astype(int),
            "otc_antibiotics": otc_antibiotics.ravel().astype(int),
            "lab_tests_total": lab_tests_total.ravel().astype(int),
            "lab_positive_dengue": lab_pos_dengue.ravel().astype(int),
            "lab_positive_respiratory": lab_pos_resp.ravel().astype(int),
            "lab_positive_waterborne": lab_pos_water.ravel().astype(int),
            "hospital_admissions_dengue": hosp_dengue.ravel().astype(int),
            "hospital_admissions_respiratory": hosp_resp.ravel().astype(int),
            "hospital_admissions_waterborne": hosp_water.ravel().astype(int),
            "hospital_admissions_total": hosp_total.ravel().astype(int),
            "cases_dengue": cases["dengue"].ravel().astype(int),
            "cases_respiratory": cases["respiratory"].ravel().astype(int),
            "cases_waterborne": cases["waterborne"].ravel().astype(int),
        }
    )

    out_dir = output_dir or DEFAULT_OUTPUT_DIR
    out_dir.mkdir(parents=True, exist_ok=True)

    sig_csv = out_dir / "signals_daily.csv"
    sig_pq = out_dir / "signals_daily.parquet"
    env_csv = out_dir / "environment_daily.csv"
    env_pq = out_dir / "environment_daily.parquet"

    signals_df.to_csv(sig_csv, index=False)
    signals_df.to_parquet(sig_pq, index=False)
    env_df.to_csv(env_csv, index=False)
    env_df.to_parquet(env_pq, index=False)

    db_loaded: dict[str, int] = {}
    if write_db:
        db_loaded["analytics_environment_daily"] = upsert_environment_daily(env_df, init_schema=init_schema)
        db_loaded["analytics_signals_daily"] = upsert_signals_daily(signals_df, init_schema=init_schema)

    return {
        "ward_count": n_wards,
        "days": days,
        "date_range": [start_dt.isoformat(), end_dt.isoformat()],
        "signals_row_count": int(len(signals_df)),
        "environment_row_count": int(len(env_df)),
        "exports": {
            "signals_csv": str(sig_csv),
            "signals_parquet": str(sig_pq),
            "environment_csv": str(env_csv),
            "environment_parquet": str(env_pq),
        },
        "db_loaded": db_loaded,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate 24-month ward-level epidemiological synthetic dataset.")
    parser.add_argument("--days", type=int, default=730, help="Number of historical days to generate (default: 730)")
    parser.add_argument("--seed", type=int, default=42, help="Random seed (default: 42)")
    parser.add_argument("--n-anchors", type=int, default=7, help="K-Means spatial anchor zones (6-8)")
    parser.add_argument("--env-source", choices=("synthetic", "auto", "live"), default="synthetic")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--write-db", action="store_true", help="Load generated data into PostgreSQL")
    parser.add_argument("--init-schema", action="store_true", help="Create PostgreSQL tables if missing")
    args = parser.parse_args()

    summary = generate_dataset(
        output_dir=args.output_dir,
        days=args.days,
        seed=args.seed,
        n_anchors=args.n_anchors,
        env_source=args.env_source,
        write_db=args.write_db,
        init_schema=args.init_schema,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
