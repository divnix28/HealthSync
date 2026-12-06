"""Adaptive signal outlier quarantine and cold-start filter.

Uses an Adaptive Rolling Modified Z-Score (Median + MAD) per facility to
quarantine anomalous reporting spikes (e.g., typo 5000 instead of 50) without
hardcoded numeric caps, and falls back to the ward median baseline for
newly registered facilities with fewer than 14 days of history.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd

DEFAULT_MIN_HISTORY_DAYS = 14
DEFAULT_ROLLING_WINDOW_DAYS = 30
DEFAULT_FACILITY_Z_THRESHOLD = 3.5
DEFAULT_COLD_START_Z_THRESHOLD = 5.0
MAD_CONSISTENCY_CONSTANT = 0.6744897501960817  # scipy.stats.norm.ppf(0.75)
MEAN_AD_CONSISTENCY_CONSTANT = 0.7978845608028654  # sqrt(2 / pi)

_DATE_COLUMN_CANDIDATES = ("record_date", "signal_date", "date", "recorded_at", "created_at", "timestamp")


def _extract_metric_series(df: pd.DataFrame, metric: str) -> pd.Series:
    """Extract numeric values for `metric` from either long or wide DataFrames."""
    if df is None or df.empty:
        return pd.Series(dtype="float64")

    subset = df
    if "metric" in subset.columns and "value" in subset.columns:
        subset = subset[subset["metric"].astype(str) == str(metric)]
        raw = subset["value"]
    elif metric in subset.columns:
        raw = subset[metric]
    elif "value" in subset.columns:
        raw = subset["value"]
    else:
        return pd.Series(dtype="float64")

    numeric = pd.to_numeric(raw, errors="coerce").dropna()
    return numeric.astype("float64")


def _apply_rolling_window(
    df: pd.DataFrame,
    window_days: int,
) -> pd.DataFrame:
    """Sort by date if a date column exists and keep the trailing `window_days`."""
    if df.empty or window_days <= 0:
        return df

    date_col = next((col for col in _DATE_COLUMN_CANDIDATES if col in df.columns), None)
    if date_col is None:
        return df.tail(window_days)

    parsed_dates = pd.to_datetime(df[date_col], errors="coerce")
    valid_mask = parsed_dates.notna()
    if not valid_mask.any():
        return df.tail(window_days)

    dated = df.loc[valid_mask].copy()
    dated["_parsed_date"] = parsed_dates.loc[valid_mask]
    dated = dated.sort_values("_parsed_date")
    max_date = dated["_parsed_date"].max()
    cutoff = max_date - pd.Timedelta(days=window_days - 1)
    windowed = dated[dated["_parsed_date"] >= cutoff]
    return windowed.drop(columns=["_parsed_date"])


def _compute_modified_z(
    value: float,
    series: pd.Series,
    fallback_series: pd.Series | None = None,
) -> tuple[float, float, float, str]:
    """Compute Modified Z-Score using Median + MAD with scale-adaptive fallbacks.

    Returns:
        (modified_z, median, mad, scale_source)
    """
    arr = series.to_numpy(dtype=np.float64)
    median = float(np.median(arr))
    abs_dev = np.abs(arr - median)
    mad = float(np.median(abs_dev))

    if mad > 0.0:
        z = MAD_CONSISTENCY_CONSTANT * abs(value - median) / mad
        return float(z), median, mad, "mad"

    # Iglewicz & Hoaglin fallback when MAD == 0: use mean absolute deviation.
    mean_ad = float(np.mean(abs_dev))
    if mean_ad > 0.0:
        z = MEAN_AD_CONSISTENCY_CONSTANT * abs(value - median) / mean_ad
        return float(z), median, mad, "mean_ad"

    # If the facility series is completely constant, borrow dispersion from ward/global.
    if fallback_series is not None and not fallback_series.empty:
        fb_arr = fallback_series.to_numpy(dtype=np.float64)
        fb_median = float(np.median(fb_arr))
        fb_mad = float(np.median(np.abs(fb_arr - fb_median)))
        if fb_mad > 0.0:
            z = MAD_CONSISTENCY_CONSTANT * abs(value - median) / fb_mad
            return float(z), median, fb_mad, "fallback_mad"
        fb_mean_ad = float(np.mean(np.abs(fb_arr - fb_median)))
        if fb_mean_ad > 0.0:
            z = MEAN_AD_CONSISTENCY_CONSTANT * abs(value - median) / fb_mean_ad
            return float(z), median, fb_mad, "fallback_mean_ad"

    # Final count-data dispersion fallback: Poisson standard deviation sqrt(max(median, 1)).
    poisson_scale = math.sqrt(max(median, 1.0))
    z = abs(value - median) / poisson_scale
    return float(z), median, 0.0, "poisson_scale"


def sanitize_signal(
    facility_id: str,
    ward_id: str,
    metric: str,
    value: float | int,
    history_df: pd.DataFrame | None,
    *,
    min_history_days: int = DEFAULT_MIN_HISTORY_DAYS,
    window_days: int = DEFAULT_ROLLING_WINDOW_DAYS,
    z_threshold: float = DEFAULT_FACILITY_Z_THRESHOLD,
    cold_start_z_threshold: float = DEFAULT_COLD_START_Z_THRESHOLD,
) -> dict[str, Any]:
    """Evaluate a facility metric report for anomalies using adaptive MAD or cold-start fallback.

    Args:
        facility_id: Unique facility identifier (pharmacy, clinic, lab, hospital).
        ward_id: Canonical string ward ID from `wards.geojson` / `ops_wards`.
        metric: Signal metric name (e.g., ``paracetamol``, ``ors``, ``inhalers``, ``antibiotics``).
        value: Submitted numeric count or measurement (finite, >= 0).
        history_df: Historical signals DataFrame (or ``None`` / empty during bootstrap).
            Supports both schemas:
            - **Long format**: ``facility_id`` (str), ``ward_id`` (str), ``metric`` (str),
              ``value`` (int64/float64), plus optional date column (``record_date``,
              ``signal_date``, ``date``, ``recorded_at``, ``created_at``, or ``timestamp``).
            - **Wide format**: ``facility_id`` (str), ``ward_id`` (str), a numeric column named
              ``<metric>`` (int64/float64), plus optional date column.
        min_history_days: Minimum facility observations required before using per-facility baseline.
        window_days: Trailing rolling window size in days/observations.
        z_threshold: Modified Z-score threshold for established facilities.
        cold_start_z_threshold: Modified Z-score threshold for cold-start facilities evaluated
            against the ward baseline.

    Returns:
        Dictionary with fixed schema:
        - ``is_outlier`` (bool): True if signal should be quarantined.
        - ``reason`` (str): Human-readable anomaly or acceptance explanation.
        - ``modified_z_score`` (float | None): Computed Modified Z-Score.
        - ``baseline_median`` (float | None): Facility (or ward/global) baseline median.
        - ``baseline_mad`` (float | None): Baseline Median Absolute Deviation.
        - ``method`` (str): ``"facility_rolling_mad"`` | ``"ward_cold_start_mad"`` |
          ``"global_cold_start_mad"`` | ``"bootstrap_no_history"`` | ``"invalid_value"``.
        - ``facility_history_count`` (int): Historical count for ``facility_id`` in window.
        - ``cold_start`` (bool): True when ``facility_history_count < min_history_days``.
    """
    try:
        numeric_value = float(value)
    except (TypeError, ValueError):
        return {
            "is_outlier": True,
            "reason": f"Non-numeric value {value!r} submitted for metric '{metric}'.",
            "modified_z_score": None,
            "baseline_median": None,
            "baseline_mad": None,
            "method": "invalid_value",
            "facility_history_count": 0,
            "cold_start": True,
        }

    if not math.isfinite(numeric_value) or numeric_value < 0.0:
        return {
            "is_outlier": True,
            "reason": (
                f"Invalid value {numeric_value} for metric '{metric}' at facility "
                f"'{facility_id}': signal counts must be finite and non-negative."
            ),
            "modified_z_score": None,
            "baseline_median": None,
            "baseline_mad": None,
            "method": "invalid_value",
            "facility_history_count": 0,
            "cold_start": True,
        }

    if history_df is None or history_df.empty:
        return {
            "is_outlier": False,
            "reason": "Accepted during cold-start bootstrap (no historical baseline available).",
            "modified_z_score": 0.0,
            "baseline_median": numeric_value,
            "baseline_mad": 0.0,
            "method": "bootstrap_no_history",
            "facility_history_count": 0,
            "cold_start": True,
        }

    df = history_df
    if "metric" in df.columns:
        df = df[df["metric"].astype(str) == str(metric)]

    # Extract ward-level and global-level baselines for fallback / cold-start.
    if "ward_id" in df.columns:
        ward_df = df[df["ward_id"].astype(str) == str(ward_id)]
    else:
        ward_df = pd.DataFrame(columns=df.columns)

    ward_windowed = _apply_rolling_window(ward_df, window_days)
    ward_series = _extract_metric_series(ward_windowed, metric)
    global_windowed = _apply_rolling_window(df, window_days)
    global_series = _extract_metric_series(global_windowed, metric)

    if "facility_id" in df.columns:
        fac_df = df[df["facility_id"].astype(str) == str(facility_id)]
    else:
        fac_df = pd.DataFrame(columns=df.columns)

    fac_windowed = _apply_rolling_window(fac_df, window_days)
    fac_series = _extract_metric_series(fac_windowed, metric)
    fac_count = int(len(fac_series))

    if fac_count >= min_history_days:
        fallback = ward_series if not ward_series.empty else global_series
        mod_z, median, mad, scale_src = _compute_modified_z(
            numeric_value,
            fac_series,
            fallback_series=fallback,
        )
        is_outlier = mod_z > z_threshold
        reason = (
            (
                f"Value {numeric_value:g} for metric '{metric}' at facility '{facility_id}' "
                f"exceeds adaptive facility baseline (median={median:g}, MAD={mad:g}, "
                f"scale={scale_src}, modified_z={mod_z:.2f} > {z_threshold:.2f})."
            )
            if is_outlier
            else (
                f"Within adaptive facility baseline (median={median:g}, MAD={mad:g}, "
                f"modified_z={mod_z:.2f} <= {z_threshold:.2f})."
            )
        )
        return {
            "is_outlier": bool(is_outlier),
            "reason": reason,
            "modified_z_score": round(mod_z, 4),
            "baseline_median": round(median, 4),
            "baseline_mad": round(mad, 4),
            "method": "facility_rolling_mad",
            "facility_history_count": fac_count,
            "cold_start": False,
        }

    # Cold-start (< 14 days of facility history): evaluate against ward median baseline.
    baseline_series = ward_series
    method = "ward_cold_start_mad"
    if len(baseline_series) < 3:
        if len(global_series) >= 3:
            baseline_series = global_series
            method = "global_cold_start_mad"
        else:
            return {
                "is_outlier": False,
                "reason": (
                    f"Accepted during cold-start for facility '{facility_id}' "
                    f"({fac_count} facility samples, insufficient ward history)."
                ),
                "modified_z_score": 0.0,
                "baseline_median": numeric_value,
                "baseline_mad": 0.0,
                "method": "bootstrap_no_history",
                "facility_history_count": fac_count,
                "cold_start": True,
            }

    mod_z, median, mad, scale_src = _compute_modified_z(
        numeric_value,
        baseline_series,
        fallback_series=global_series,
    )
    is_outlier = mod_z > cold_start_z_threshold
    reason = (
        (
            f"Cold-start anomaly: value {numeric_value:g} for metric '{metric}' at new facility "
            f"'{facility_id}' ({fac_count}d history) deviates sharply from ward '{ward_id}' "
            f"baseline (ward_median={median:g}, MAD={mad:g}, scale={scale_src}, "
            f"modified_z={mod_z:.2f} > {cold_start_z_threshold:.2f})."
        )
        if is_outlier
        else (
            f"Cold-start accepted against ward '{ward_id}' baseline "
            f"(ward_median={median:g}, MAD={mad:g}, modified_z={mod_z:.2f} <= "
            f"{cold_start_z_threshold:.2f})."
        )
    )
    return {
        "is_outlier": bool(is_outlier),
        "reason": reason,
        "modified_z_score": round(mod_z, 4),
        "baseline_median": round(median, 4),
        "baseline_mad": round(mad, 4),
        "method": method,
        "facility_history_count": fac_count,
        "cold_start": True,
    }
