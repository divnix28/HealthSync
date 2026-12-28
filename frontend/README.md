# HealthSync frontend (Member 5)

    npm install
    cp .env.example .env.local
    npm run dev      # http://localhost:5173
    npm run build

Demo simulator: Ctrl+Shift+D or /demo-sim. It needs the backend's DEMO_API_KEY, typed in the drawer.

## Assumed API shapes (confirm with the team)
- Login: POST {username,password} -> {access_token}; /auth/me -> {user_id, role, name?, patient_id?}
- /forecasts/wards -> [{ward_id, risk_tier, forecast:[{day,p10,p50,p90}], drivers:["plain text"]}]
- /forecasts/resources -> {expected_cases, horizons:{"7":{...numbers},"14":{...numbers}}}
- simulate-policy: {ward_id,disease,extra_beds,containment_strength (0-100),intervention_start_day}
  -> {baseline:[{day,cases,icu_occupancy_pct}], intervention:[...]}
- /geo/wards/search -> [{ward_id, name}]

Response shapes are read in src/command/api.js, ResourceTable.jsx and WardDrawer.jsx.
