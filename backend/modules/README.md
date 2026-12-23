# Member 4 (Pod B): Clinical Workflows, Routing & Demo Engine

City-agnostic FastAPI workflow modules strictly scoped to `/backend/modules/`, aligned with Member 1's analytics schemas (`analytics_environment_daily`, `analytics_signals_daily`, CPCB NAQI breakpoints, and adaptive MAD `sanitize_signal()`).

## Zero City Hardcoding Guarantee

All modules enforce the Critical Architecture Override:
- Zero hardcoded city names, ward prefixes, ward counts, bounding boxes, lake/locality names, or preset data in Python code.
- `ward_id` is accepted and validated dynamically as an arbitrary canonical string against `ops_wards`.
- Coordinate bounds are validated dynamically against `ops_wards` PostGIS `ST_Extent(geom)` via `WorkflowBackendProvider.get_region_bbox()`.
- `GET /api/v1/demo/presets` loads strictly from `/seeds/{region}/demo_presets.json` with path-traversal protection.

## Module Structure

```
backend/modules/
├── __init__.py                 # Lazy-exported routers & create_modules_router()
├── contracts.py                # Shared Pydantic v2 schemas, Coordinate Order Law, enums
├── deps.py                     # WorkflowBackendProvider Protocol + MLServiceClient + require_role delegate
├── geo_utils.py                # Haversine, OSRM client (strict <=2.0s deadline), cached-matrix & 1.35x fallback
├── triage/
│   ├── scorer.py               # Weighted clinical scorer + red-flag safety floor + non-diagnostic guardrail
│   └── router.py               # POST /api/v1/triage/assess
├── routing/
│   ├── service.py              # Multi-factor bed-aware optimizer + capacity patch validation
│   └── router.py               # GET /api/v1/routing/hospitals, POST /api/v1/routing/reserve-bed, GET/PATCH /api/v1/hospitals/my-capacity
├── consultations/
│   ├── service.py              # Cryptographic Jitsi room URL & bounded consent expiry helpers
│   └── router.py               # GET /api/v1/doctors/available, POST /api/v1/consultations/book, GET /api/v1/doctor/queue, POST /api/v1/consultations/{id}/complete
├── pharmacy/
│   ├── rebalancing.py          # Nearest-surplus / min-cost matching weighted by road distance & days-of-cover
│   └── router.py               # POST /api/v1/pharmacy/daily-log, POST /api/v1/transfers/request, GET /api/v1/transfers/matches, POST /api/v1/transfers/{id}/accept
├── demo/
│   ├── simulator.py            # Lagged weather/AQI + syndromic surge generator matching Member 1 & CPCB NAQI
│   └── router.py               # GET /api/v1/demo/presets, POST /api/v1/demo/inject-outbreak, POST /api/v1/demo/reset
└── tests/
    ├── test_pure_logic.py      # Stdlib unittest suite (compiles all files, checks zero city hardcoding, verifies all algorithms)
    └── test_endpoints.py       # Full FastAPI TestClient integration tests (all 13 endpoints)
```

## Endpoints Implemented (16 routes)

| Deliverable | Method & Path | Role / Auth | Notes |
| --- | --- | --- | --- |
| D1 | `POST /api/v1/triage/assess` | Public / Patient | Non-diagnostic guidance + mandatory disclaimer + safety floor + `emit_anonymised_signal()` |
| D2 | `GET /api/v1/routing/hospitals?lat=&lng=&need=` | Public / Patient | OSRM `(lng,lat)` with global `<=2.0s` cap -> cached matrix -> `Haversine * 1.35` fallback |
| D2 | `POST /api/v1/routing/reserve-bed` | Public / Patient | Calls `reserve_bed_atomic()`; maps concurrency race to HTTP `409` |
| D2 | `GET /api/v1/hospitals/my-capacity` | `hospital_doctor` | Own hospital beds/ICU/oxygen + active holds |
| D2 | `PATCH /api/v1/hospitals/my-capacity` | `hospital_doctor` | Guards against dropping below `occupied + held` (`409`) |
| D3 | `GET /api/v1/doctors/available` | Public / Patient | Cross-hospital filterable by `specialty`, `language`, `earliest_before` |
| D3 | `POST /api/v1/consultations/book` | `patient` / `hospital_doctor` / `admin` | Atomic slot lock + unique Jitsi URL + consultation-scoped consent token |
| D3 | `GET /api/v1/doctor/queue` | `hospital_doctor` | Strips `triage_summary` unless `verify_consent_token()` is active |
| D3 | `POST /api/v1/consultations/{id}/complete` | `hospital_doctor` | Writes `phi_prescriptions` and closes consent token |
| D4 | `POST /api/v1/pharmacy/daily-log` | `pharmacy_lab` | Single or batch array with `idempotency_key`, ward-spoof `403`, quarantine warnings |
| D4 | `POST /api/v1/transfers/request` | `hospital_doctor` / `pharmacy_lab` | Logs shortage (`deficit`) or opted-in buffer (`surplus`) |
| D4 | `GET /api/v1/transfers/matches` | Facility / Authority / Admin | Min-cost road-distance + days-of-cover matcher (donor reserve safety floor) |
| D4 | `POST /api/v1/transfers/{id}/accept` | `hospital_doctor` / `pharmacy_lab` | Atomic peer stock transfer confirmation (`409` on race) |
| D5 | `GET /api/v1/demo/presets` | Public / Demo panel | Reads `/seeds/{region}/demo_presets.json` dynamically |
| D5 | `POST /api/v1/demo/inject-outbreak` | `X-Demo-Key` | Multi-day organic surge matching Member 1 lag structure + calls `POST /ml/forecast/recalculate` |
| D5 | `POST /api/v1/demo/reset` | `X-Demo-Key` | Snapshot rollback of tagged rows + calls `POST /ml/forecast/recalculate` |

## Integration Notes for Member 3 PR

1. Copy `backend/modules/` into your repository on branch `m4-backend-workflows` branched off `dev`:
   ```bash
   git checkout dev && git pull origin dev && git checkout -b m4-backend-workflows
   ```
2. In `/backend/core/workflow_adapter.py`, implement `WorkflowBackendProvider` (defined in `backend/modules/deps.py`) wrapping your SQLAlchemy models, `emit_anonymised_signal()`, `issue_consent_token()`, `verify_consent_token()`, `close_consent_token()`, `reserve_bed_atomic()`, and `book_doctor_slot_atomic()`.
3. In `/backend/core/main.py`, mount all Member 4 routes with two lines:
   ```python
   from backend.modules import create_modules_router
   app.include_router(create_modules_router())
   ```
4. Environment variables used:
   - `ML_SERVICE_URL` (default `http://localhost:8001`)
   - `ML_RECALCULATE_TIMEOUT_SEC` (default `15.0`)
   - `OSRM_BASE_URL` (default `https://router.project-osrm.org`)
   - `OSRM_ENABLED` (default `true`)
   - `ROUTING_FALLBACK_SPEED_KMH` (default `28.0`)
   - `DEMO_API_KEY` (required to enable `/demo/inject-outbreak` and `/demo/reset`)
   - `HEALTHSYNC_REGION` (optional; falls back to auto-discovering `/seeds/<region>/demo_presets.json`)
   - `HEALTHSYNC_REPO_ROOT` (optional explicit path containing `/seeds/`)
   - `JITSI_BASE_URL` (default `https://meet.jit.si`)

## Verification Commands

```bash
# Pure-logic unit tests, syntax compilation & zero-city-hardcoding audit (stdlib only)
python3 -m unittest backend/modules/tests/test_pure_logic.py -v

# Full FastAPI integration tests (inside repo virtualenv with fastapi, httpx, pytest)
pytest backend/modules/tests/test_endpoints.py -v
```
