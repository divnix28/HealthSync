"""Zero-PHI PostgreSQL loader for analytics_environment_daily and analytics_signals_daily.

Never accesses or modifies any ``phi_*`` tables. Reads connection parameters
from ``DATABASE_URL`` or standard ``PG*`` environment variables and performs
idempotent batch upserts using ``psycopg2.extras.execute_values``.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Any

import pandas as pd
import psycopg2
from psycopg2.extras import execute_values

ANALYTICS_ENV_DDL = """
CREATE TABLE IF NOT EXISTS analytics_environment_daily (
    ward_id TEXT NOT NULL,
    record_date DATE NOT NULL,
    rainfall_mm DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    temp_mean_c DOUBLE PRECISION NOT NULL,
    temp_min_c DOUBLE PRECISION,
    temp_max_c DOUBLE PRECISION,
    humidity_pct DOUBLE PRECISION NOT NULL,
    aqi DOUBLE PRECISION NOT NULL,
    pm25 DOUBLE PRECISION,
    pm10 DOUBLE PRECISION,
    anchor_id TEXT,
    source TEXT DEFAULT 'open_meteo',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (ward_id, record_date)
);
"""

ANALYTICS_SIGNALS_DDL = """
CREATE TABLE IF NOT EXISTS analytics_signals_daily (
    ward_id TEXT NOT NULL,
    record_date DATE NOT NULL,
    triage_dengue INTEGER NOT NULL DEFAULT 0,
    triage_respiratory INTEGER NOT NULL DEFAULT 0,
    triage_waterborne INTEGER NOT NULL DEFAULT 0,
    triage_total INTEGER NOT NULL DEFAULT 0,
    otc_paracetamol INTEGER NOT NULL DEFAULT 0,
    otc_ors INTEGER NOT NULL DEFAULT 0,
    otc_inhalers INTEGER NOT NULL DEFAULT 0,
    otc_antibiotics INTEGER NOT NULL DEFAULT 0,
    lab_tests_total INTEGER NOT NULL DEFAULT 0,
    lab_positive_dengue INTEGER NOT NULL DEFAULT 0,
    lab_positive_respiratory INTEGER NOT NULL DEFAULT 0,
    lab_positive_waterborne INTEGER NOT NULL DEFAULT 0,
    hospital_admissions_dengue INTEGER NOT NULL DEFAULT 0,
    hospital_admissions_respiratory INTEGER NOT NULL DEFAULT 0,
    hospital_admissions_waterborne INTEGER NOT NULL DEFAULT 0,
    hospital_admissions_total INTEGER NOT NULL DEFAULT 0,
    cases_dengue INTEGER NOT NULL DEFAULT 0,
    cases_respiratory INTEGER NOT NULL DEFAULT 0,
    cases_waterborne INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (ward_id, record_date)
);
"""

_DATE_ALIASES = ("record_date", "signal_date", "date")


def get_connection(dsn: str | None = None):
    """Open a PostgreSQL connection from explicit DSN or DATABASE_URL / PG* env vars."""
    conn_str = dsn or os.getenv("DATABASE_URL")
    if conn_str:
        return psycopg2.connect(conn_str)
    return psycopg2.connect(
        host=os.getenv("PGHOST", "localhost"),
        port=int(os.getenv("PGPORT", "5432")),
        dbname=os.getenv("PGDATABASE", "healthsync"),
        user=os.getenv("PGUSER", "postgres"),
        password=os.getenv("PGPASSWORD", ""),
    )


def _get_table_columns(conn, table_name: str) -> list[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = %s
            ORDER BY ordinal_position
            """,
            (table_name,),
        )
        return [r[0] for r in cur.fetchall()]


def _upsert_dataframe(
    df: pd.DataFrame,
    table_name: str,
    ddl: str,
    *,
    dsn: str | None = None,
    init_schema: bool = False,
    page_size: int = 2000,
) -> int:
    if df.empty:
        return 0
    if table_name.startswith("phi_"):
        raise PermissionError(f"Hard Privacy Wall violation: cannot write to '{table_name}'")

    with get_connection(dsn) as conn:
        if init_schema:
            with conn.cursor() as cur:
                cur.execute(ddl)
            conn.commit()

        existing_cols = _get_table_columns(conn, table_name)
        if not existing_cols:
            raise RuntimeError(
                f"PostgreSQL table '{table_name}' does not exist. "
                "Run Member 3's migrations or pass --init-schema."
            )

        work_df = df.copy()
        # Align date column name dynamically if upstream schema uses signal_date or date.
        target_date_col = next((c for c in _DATE_ALIASES if c in existing_cols), "record_date")
        source_date_col = next((c for c in _DATE_ALIASES if c in work_df.columns), None)
        if source_date_col and source_date_col != target_date_col:
            work_df = work_df.rename(columns={source_date_col: target_date_col})

        usable_cols = [c for c in work_df.columns if c in existing_cols]
        if "ward_id" not in usable_cols or target_date_col not in usable_cols:
            raise ValueError(f"Missing primary key columns (ward_id, {target_date_col}) for {table_name}")

        work_df = work_df[usable_cols]
        records = [
            tuple(None if pd.isna(v) else (v.item() if hasattr(v, "item") else v) for v in row)
            for row in work_df.itertuples(index=False, name=None)
        ]

        cols_sql = ", ".join(usable_cols)
        update_cols = [c for c in usable_cols if c not in ("ward_id", target_date_col)]
        update_sql = ", ".join(f"{c} = EXCLUDED.{c}" for c in update_cols)
        if "updated_at" in existing_cols and "updated_at" not in usable_cols:
            update_sql = f"{update_sql}, updated_at = NOW()" if update_sql else "updated_at = NOW()"

        sql = (
            f"INSERT INTO {table_name} ({cols_sql}) VALUES %s "
            f"ON CONFLICT (ward_id, {target_date_col}) DO UPDATE SET {update_sql}"
        )
        with conn.cursor() as cur:
            execute_values(cur, sql, records, page_size=page_size)
        conn.commit()
        return len(records)


def upsert_environment_daily(
    env_df: pd.DataFrame,
    *,
    dsn: str | None = None,
    init_schema: bool = False,
) -> int:
    """Upsert ward-level daily environmental metrics into ``analytics_environment_daily``."""
    return _upsert_dataframe(
        env_df,
        "analytics_environment_daily",
        ANALYTICS_ENV_DDL,
        dsn=dsn,
        init_schema=init_schema,
    )


def upsert_signals_daily(
    signals_df: pd.DataFrame,
    *,
    dsn: str | None = None,
    init_schema: bool = False,
) -> int:
    """Upsert ward-level daily epidemiological signals into ``analytics_signals_daily``."""
    return _upsert_dataframe(
        signals_df,
        "analytics_signals_daily",
        ANALYTICS_SIGNALS_DDL,
        dsn=dsn,
        init_schema=init_schema,
    )


def _read_table_file(path: Path) -> pd.DataFrame:
    if path.suffix.lower() == ".parquet":
        return pd.read_parquet(path)
    return pd.read_csv(path)


def main() -> None:
    parser = argparse.ArgumentParser(description="Load exported environment and signals data into PostgreSQL.")
    parser.add_argument("--env-path", type=Path, default=None, help="Path to environment_daily CSV/Parquet")
    parser.add_argument("--signals-path", type=Path, default=None, help="Path to signals_daily CSV/Parquet")
    parser.add_argument("--dsn", default=None, help="Optional PostgreSQL DSN (defaults to DATABASE_URL / PG* env)")
    parser.add_argument("--init-schema", action="store_true", help="Create analytics tables if missing")
    args = parser.parse_args()

    if not args.env_path and not args.signals_path:
        parser.error("Provide at least one of --env-path or --signals-path")

    results: dict[str, Any] = {}
    if args.env_path:
        env_df = _read_table_file(args.env_path)
        results["analytics_environment_daily_rows"] = upsert_environment_daily(
            env_df,
            dsn=args.dsn,
            init_schema=args.init_schema,
        )
    if args.signals_path:
        sig_df = _read_table_file(args.signals_path)
        results["analytics_signals_daily_rows"] = upsert_signals_daily(
            sig_df,
            dsn=args.dsn,
            init_schema=args.init_schema,
        )
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
