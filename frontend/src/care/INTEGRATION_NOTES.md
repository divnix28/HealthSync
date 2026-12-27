# Member 6 (`/frontend/src/care/`) → Member 5 Integration Notes

All modules under `/frontend/src/care/` are now **plain JavaScript / JSX (`.js` / `.jsx`)** matching Member 5's Vite + React JS workspace (`origin/m5-frontend-command`).

> **Heads-up for `frontend/src/App.jsx`:** On `origin/m5-frontend-command`, line 12 currently globs `./care/index.ts`. Please update that glob path to:
> ```js
> const care = import.meta.glob('./care/index.js')['./care/index.js'];
> ```

---

## 1. Required npm Packages & Global CSS

Dependencies imported inside `/frontend/src/care/`:
- `react` (`^18.3.1`)
- `react-dom` (`^18.3.1`)
- `leaflet` (`^1.9.4`)
- `react-router-dom` (`^6.28.0`) — used by Member 5's router shell

Ensure `leaflet/dist/leaflet.css` is imported once globally (also imported directly in `EmergencyRoutingMap.jsx`).

---

## 2. Exact Routes & Component Exports

All components are exported as **named exports** from `/frontend/src/care/index.js` (and default-exported from their respective files):

| Route Path | Role | Component Export | Source File |
| :--- | :--- | :--- | :--- |
| `/patient/*` | `patient` | `PatientCarePortal` | `/frontend/src/care/patient/PatientCarePortal.jsx` |
| `/patient/consult/:id` | `patient` | `ConsultationRoomPage` (`role="patient"`) | `/frontend/src/care/consult/ConsultationRoomPage.jsx` |
| `/doctor/*` | `hospital_doctor` | `DoctorWorkspace` | `/frontend/src/care/doctor/DoctorWorkspace.jsx` |
| `/doctor/consult/:id` | `hospital_doctor` | `ConsultationRoomPage` (`role="doctor"`) | `/frontend/src/care/consult/ConsultationRoomPage.jsx` |
| `/pharmacy/*` | `pharmacy_lab` | `PharmacyInventoryApp` | `/frontend/src/care/pharmacy/PharmacyInventoryApp.jsx` |

Note: `ConsultationRoomPage` expects `consultationId` (from `:id`), `role`, and `jitsiRoomUrl` (from booking response or `/api/v1/doctor/queue`). `DoctorWorkspace` also accepts `initialConsultationId` to deep-link straight into the side-by-side active call view.

---

## 3. Shared API Client & Auth Adapter Seam (2-Line Swap)

Connect Member 5's shared auth context & HTTP helper once inside `App.jsx` (or app bootstrap):

```js
import { configureCareApiClient, configureCareAuthAdapter } from './care/index.js';
import { BASE, token } from './shared/api';

configureCareApiClient({ baseUrl: BASE });
configureCareAuthAdapter({
  getAccessToken: token.get,
  getCurrentSession: () =>
    user && {
      ...user,
      userId: user.user_id,
      patientId: user.patient_id,
      displayName: user.name,
      ward_id: user.ward_id,
      facility_id: user.facility_id,
      token: token.get(),
    },
});
```

- `adapters/apiClient.js` defaults to `import.meta.env.VITE_API_BASE_URL` or same-origin relative URLs until `configureCareApiClient(...)` is called. It also accepts an optional custom `fetcher` if you prefer delegating to another HTTP client.
- `adapters/authAdapter.js` exposes `getCareAccessToken()`, `getCareSession()`, `getCarePatientId()`, `getCareWardId()`, and `getCareFacilityId()`. Including `ward_id` on the session object scopes `RestockForecastPanel.jsx` and `POST /api/v1/pharmacy/daily-log` automatically.

---

## 4. Offline IndexedDB & `vite-plugin-pwa` Coordination

- `pharmacy/offlineStore.js` manages a single native IndexedDB database: **`healthsync_pharmacy_offline_v1`** (schema **v2**).
- Object stores:
  - `inventory` (keyPath: `item_key`) — generic medicine stock cache linked to Member 1's canonical `otc_*` columns.
  - `sync_queue` (keyPath: `idempotency_key`) — idempotent offline outbox posted to `POST /api/v1/pharmacy/daily-log`, preserving `sanitizer.py` quarantine flags (`is_outlier`, `reason`, `modified_z_score`, `cold_start`).
  - `forecasts` (keyPath: `cache_key`) — cached 7-to-14-day restock forecasts from `GET /api/v1/forecasts/resources` with `cached_at` timestamps.
- Because all app data lives cleanly in IndexedDB (not the Cache Storage API), it coexists cleanly alongside `vite-plugin-pwa` Service Worker asset caching with zero key collisions.
- Do **not** cache `POST` API mutations in the Service Worker; `syncEngine.js` owns retrying and conflict/quarantine reconciliation.

---

## 5. Locked Contracts & Coordinate Law

- Target diseases strictly match `/contracts/diseases.json`: `dengue`, `respiratory`, `waterborne`.
- Pharmacy/lab daily log strictly binds to the 8 locked columns from `/contracts/analytics_schema.md`:
  - `otc_paracetamol`, `otc_ors`, `otc_inhalers`, `otc_antibiotics`
  - `lab_tests_total`, `lab_positive_dengue`, `lab_positive_respiratory`, `lab_positive_waterborne`
- Coordinate law enforced everywhere: JSON payloads use `{ lat, lng }`; Leaflet markers use `[lat, lng]`; GeoJSON polylines stay `[lng, lat]` (rendered natively via `L.geoJSON`).
