# HealthSync Multilingual Telegram Bot (EN / हिंदी)

City-agnostic async Telegram bot built with `python-telegram-bot` v20+ and `httpx`.
Works for any region loaded by the backend — zero city names, ward prefixes, or coordinates are hardcoded.

## Setup

```bash
python -m venv .venv
source .venv/bin/activate  # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r bot/requirements.txt
cp bot/.env.example bot/.env
```

Set `TELEGRAM_BOT_TOKEN` and `API_BASE_URL` in `bot/.env` (optionally set `WEB_APP_URL` to surface a booking link for tele-consultations).

## Run

From the repository root:

```bash
python -m bot.main
```

## Features

- **Per-chat language switcher**: English / हिंदी (`/start`, `/language`).
- **City-neutral location onboarding**: Share live Telegram GPS pin (`GET /api/v1/geo/resolve-ward`), type any locality/neighbourhood (`GET /api/v1/geo/wards/search`), or use the region default center (`GET /api/v1/geo/region-meta`). Silently resolves to canonical `ward_id`.
- **Guided non-diagnostic triage**: Prominent EN/HI non-diagnostic disclaimer covering strictly the 3 target domains (`dengue`, `respiratory`, `waterborne`) plus safety-floor warning signs (`POST /api/v1/triage/assess`).
- **Dynamic outcome actions**:
  - `self_care_monitor` / `tele_consult_recommended` → fetches available doctors (`GET /api/v1/doctors/available`) filtered by language preference with earliest open slots and booking guidance.
  - `urgent_er_routing` → fetches ranked hospitals (`GET /api/v1/routing/hospitals`), allows switching between `ICU`, `General`, and `Oxygen`, and provides 1-tap **Hold Bed (15 min)** (`POST /api/v1/routing/reserve-bed`) with automatic refresh on HTTP `409 Conflict`.
- **Graceful error handling**: Handles unreachable API, timeouts, HTTP `409`, and HTTP `422` cleanly in both English and Hindi.
