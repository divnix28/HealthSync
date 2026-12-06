# Member 1 (Pod A: Data & GIS Engineer)

City-agnostic spatial contracts, clustered weather/AQI ingestion, 24-month epidemiological dataset generator, and adaptive outlier sanitizer.

## Installation (for Member 2 & Member 3 Services)

Because `ml-pipeline` contains a hyphen, install this module as an editable Python package (`health_data_pipeline`) via [`pyproject.toml`](pyproject.toml):

```bash
pip install -e ./ml-pipeline/data
```

Or install dependencies directly via [`requirements.txt`](requirements.txt):

```bash
pip install -r ml-pipeline/data/requirements.txt
```

Then import cleanly from any service without `sys.path` workarounds:

```python
from health_data_pipeline.sanitizer import sanitize_signal
```

See [`/contracts/analytics_schema.md`](../../contracts/analytics_schema.md) for the locked PostgreSQL table schemas (`analytics_environment_daily`, `analytics_signals_daily`), leading signal columns, and full `sanitize_signal` input/output contract.

## Deliverables

1. **`clean_wards.py`** — Cleans `/seeds/{region}/raw_wards.geojson` (repairs unclosed rings & invalid geometries, dissolves duplicate wards, imputes missing population, simplifies within <1 MB, standardizes properties) and generates:
   - `/contracts/wards.geojson`
   - `/contracts/ward_adjacency.json` (50 m projected buffer, inverse-distance weights, configurable water/physical barriers)
   - `/contracts/diseases.json` (`dengue`, `respiratory`, `waterborne`)
2. **`spatial_anchors.py` + `weather_aqi_ingest.py`** — Dynamically clusters loaded ward centroids into 6–8 K-Means spatial anchor zones, fetches weather (Open-Meteo) and air quality (OpenAQ v3 / Open-Meteo Air Quality with Indian CPCB NAQI calculation) for anchor points only, caches locally in SQLite + JSON, assigns values to all wards, and upserts into `analytics_environment_daily`.
3. **`generate_synthetic_data.py` + `db_loader.py`** — Generates 24 months (730 days) of realistic daily ward-level surveillance data with lagged rainfall/AQI forcing, adjacency-graph spatial spillover, localized shocks, overdispersed noise, reporting delays, and weekend dips. Exports CSV/Parquet and loads `analytics_signals_daily` & `analytics_environment_daily`.
4. **`sanitizer.py`** — Exposes `sanitize_signal(facility_id, ward_id, metric, value, history_df)` with Adaptive Rolling Modified Z-Score (Median + MAD) and `< 14 days` Cold-Start Fallback against ward median baselines.

## Verification Commands

```bash
# 1. Clean raw region boundaries -> /contracts/wards.geojson & /contracts/ward_adjacency.json
python ml-pipeline/data/clean_wards.py --region bhopal

# 2. Run clustered weather & AQI ingestion (7 anchors, 7 days)
python ml-pipeline/data/weather_aqi_ingest.py --n-anchors 7 --days 7

# 3. Generate 24-month (730-day) training CSV/Parquet exports
python ml-pipeline/data/generate_synthetic_data.py --days 730 --seed 42

# 4. (Optional when PostgreSQL is running) Load into analytics tables
python ml-pipeline/data/db_loader.py \
  --env-path ml-pipeline/data/generated/environment_daily.parquet \
  --signals-path ml-pipeline/data/generated/signals_daily.parquet \
  --init-schema

# 5. Run unit & integration tests
pytest ml-pipeline/data/tests/test_data_pipeline.py -v
```
