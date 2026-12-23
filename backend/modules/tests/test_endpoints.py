"""FastAPI integration tests for all Member 4 endpoints.

Run inside the shared repo environment (with fastapi, httpx, pytest installed):
    pytest backend/modules/tests/test_endpoints.py -v
"""

from __future__ import annotations

import json
import os
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

fastapi = pytest.importorskip("fastapi")
pytest.importorskip("httpx")
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.modules import create_modules_router
from backend.modules.deps import (
    AuthenticatedUser,
    ConflictError,
    MLServiceClient,
    NotFoundError,
    RegionBBox,
    configure_ml_client,
    configure_provider,
    configure_role_dependency,
    reset_runtime_hooks,
)


class InMemoryProvider:
    """Thread-safe in-memory double satisfying `WorkflowBackendProvider`."""

    def __init__(self) -> None:
        self.region_name = "sample_region"
        self.wards = {"W01", "W02", "W03"}
        self.bbox = RegionBBox(min_lat=12.90, max_lat=13.15, min_lng=77.50, max_lng=77.75, region_name="sample_region", ward_count=3)
        self.triage_sessions: dict[str, dict[str, Any]] = {}
        self.emitted_signals: list[dict[str, Any]] = []
        self.quarantine_next_metric: str | None = None
        self.hospitals: dict[str, dict[str, Any]] = {
            "H01": {
                "hospital_id": "H01",
                "name": "District General",
                "ward_id": "W01",
                "lat": 12.97,
                "lng": 77.59,
                "general_total": 50,
                "general_occupied": 30,
                "general_held": 0,
                "icu_total": 2,
                "icu_occupied": 1,
                "icu_held": 0,
                "oxygen_total": 20,
                "oxygen_occupied": 10,
                "oxygen_held": 0,
                "active_reservations": [],
            },
            "H02": {
                "hospital_id": "H02",
                "name": "Metro Care",
                "ward_id": "W02",
                "lat": 13.02,
                "lng": 77.64,
                "general_total": 40,
                "general_occupied": 15,
                "general_held": 0,
                "icu_total": 5,
                "icu_occupied": 5,
                "icu_held": 0,
                "oxygen_total": 15,
                "oxygen_occupied": 5,
                "oxygen_held": 0,
                "active_reservations": [],
            },
        }
        self.slots: dict[str, dict[str, Any]] = {
            "SLOT_1": {
                "slot_id": "SLOT_1",
                "doctor_id": "DOC_1",
                "hospital_id": "H01",
                "start": datetime(2026, 12, 24, 9, 0, tzinfo=timezone.utc),
                "end": datetime(2026, 12, 24, 9, 30, tzinfo=timezone.utc),
                "booked": False,
            }
        }
        self.consultations: dict[str, dict[str, Any]] = {}
        self.consents: dict[str, dict[str, Any]] = {}
        self.prescriptions: dict[str, dict[str, Any]] = {}
        self.idempotency: dict[tuple[str, str], dict[str, Any]] = {}
        self.inventory_updates: list[dict[str, Any]] = []
        self.transfers: dict[str, dict[str, Any]] = {}
        self.env_rows: dict[tuple[str, date], dict[str, Any]] = {}
        self.sig_rows: dict[tuple[str, date], dict[str, Any]] = {}
        self.demo_snapshots: list[dict[str, Any]] = []
        self.forecast_calls = 0

    def get_region_bbox(self) -> RegionBBox:
        return self.bbox

    def ward_exists(self, ward_id: str) -> bool:
        return ward_id in self.wards

    def resolve_ward_from_point(self, lat: float, lng: float) -> str:
        return "W01" if lat < 13.0 else "W02"

    def get_active_region_name(self) -> str:
        return self.region_name

    def emit_anonymised_signal(self, *, ward_id: str, record_date: date, metric: str, value: int, facility_id: str | None = None, source: str = "clinical_workflow") -> dict[str, Any]:
        if self.quarantine_next_metric == metric:
            return {"status": "quarantined", "is_outlier": True, "reason": f"Extreme spike for {metric}", "modified_z_score": 18.4, "baseline_median": 20.0}
        entry = {"ward_id": ward_id, "record_date": record_date, "metric": metric, "value": value, "facility_id": facility_id, "source": source}
        self.emitted_signals.append(entry)
        return {"status": "accepted", "is_outlier": False}

    def save_triage_session(self, record: dict[str, Any]) -> dict[str, Any]:
        self.triage_sessions[record["triage_session_id"]] = record
        return record

    def get_triage_session(self, triage_session_id: str) -> dict[str, Any] | None:
        return self.triage_sessions.get(triage_session_id)

    def list_hospitals_with_capacity(self, need: str) -> list[dict[str, Any]]:
        out = []
        for h in self.hospitals.values():
            row = dict(h)
            row[f"{need}_available"] = row[f"{need}_total"] - row[f"{need}_occupied"] - row[f"{need}_held"]
            out.append(row)
        return out

    def get_road_distance_matrix(self) -> dict[tuple[str, str], dict[str, float]] | None:
        return None

    def reserve_bed_atomic(self, *, hospital_id: str, need: str, hold_minutes: int, patient_ref: str | None = None, triage_session_id: str | None = None) -> dict[str, Any]:
        h = self.hospitals.get(hospital_id)
        if not h:
            raise NotFoundError(f"Unknown hospital {hospital_id}")
        avail = h[f"{need}_total"] - h[f"{need}_occupied"] - h[f"{need}_held"]
        if avail <= 0:
            raise ConflictError(f"No {need} capacity remaining at {hospital_id}")
        h[f"{need}_held"] += 1
        expires_at = datetime.now(timezone.utc) + timedelta(minutes=hold_minutes)
        rid = f"res_{len(h['active_reservations']) + 1}"
        h["active_reservations"].append({"reservation_id": rid, "need": need, "status": "held", "expires_at": expires_at, "triage_session_id": triage_session_id})
        return {"reservation_id": rid, "hospital_id": hospital_id, "need": need, "status": "held", "hold_minutes": hold_minutes, "expires_at": expires_at, "remaining_available": avail - 1}

    def get_hospital_capacity(self, hospital_id: str) -> dict[str, Any]:
        h = self.hospitals.get(hospital_id)
        if not h:
            raise NotFoundError(f"Unknown hospital {hospital_id}")
        return {
            "hospital_id": h["hospital_id"],
            "hospital_name": h["name"],
            "ward_id": h["ward_id"],
            **{
                b: {
                    "total": h[f"{b}_total"],
                    "occupied": h[f"{b}_occupied"],
                    "held": h[f"{b}_held"],
                    "available": h[f"{b}_total"] - h[f"{b}_occupied"] - h[f"{b}_held"],
                }
                for b in ("general", "icu", "oxygen")
            },
            "active_reservations": h["active_reservations"],
            "updated_at": datetime.now(timezone.utc),
        }

    def update_hospital_capacity(self, hospital_id: str, updates: dict[str, int]) -> dict[str, Any]:
        self.hospitals[hospital_id].update(updates)
        return self.get_hospital_capacity(hospital_id)

    def list_available_doctors(self, *, specialty: str | None = None, language: str | None = None, earliest_before: datetime | None = None) -> list[dict[str, Any]]:
        s = self.slots["SLOT_1"]
        return [
            {
                "doctor_id": "DOC_1",
                "name": "Dr. A. Rao",
                "specialty": "general_medicine",
                "languages": ["English", "Hindi"],
                "hospital_id": "H01",
                "hospital_name": "District General",
                "ward_id": "W01",
                "earliest_slot_id": None if s["booked"] else s["slot_id"],
                "earliest_slot_start": None if s["booked"] else s["start"],
                "earliest_slot_end": None if s["booked"] else s["end"],
                "available_slot_count": 0 if s["booked"] else 1,
            }
        ]

    def book_doctor_slot_atomic(self, *, doctor_id: str, slot_id: str, patient_id: str, triage_session_id: str | None = None, reason_for_visit: str | None = None, jitsi_room_url: str) -> dict[str, Any]:
        s = self.slots.get(slot_id)
        if not s:
            raise NotFoundError("Slot not found")
        if s["booked"]:
            raise ConflictError("Slot already booked")
        s["booked"] = True
        cid = f"con_{len(self.consultations) + 1}"
        rec = {"consultation_id": cid, "doctor_id": doctor_id, "hospital_id": s["hospital_id"], "slot_id": slot_id, "slot_start": s["start"], "slot_end": s["end"], "patient_id": patient_id, "triage_session_id": triage_session_id, "jitsi_room_url": jitsi_room_url, "status": "scheduled"}
        self.consultations[cid] = rec
        return rec

    def issue_consent_token(self, *, patient_id: str, doctor_id: str, consultation_id: str, expires_at: datetime) -> dict[str, Any]:
        tok = {"consent_token_id": f"ct_{consultation_id}", "patient_id": patient_id, "doctor_id": doctor_id, "expires_at": expires_at, "active": True}
        self.consents[consultation_id] = tok
        return tok

    def verify_consent_token(self, *, consultation_id: str, doctor_id: str) -> dict[str, Any]:
        tok = self.consents.get(consultation_id)
        if not tok or tok["doctor_id"] != doctor_id:
            return {"active": False, "expires_at": None}
        return {"active": bool(tok["active"]), "expires_at": tok["expires_at"]}

    def close_consent_token(self, *, consultation_id: str) -> bool:
        if consultation_id in self.consents:
            self.consents[consultation_id]["active"] = False
            return True
        return False

    def get_doctor_queue(self, doctor_id: str) -> list[dict[str, Any]]:
        return [c for c in self.consultations.values() if c["doctor_id"] == doctor_id]

    def get_consultation(self, consultation_id: str) -> dict[str, Any] | None:
        return self.consultations.get(consultation_id)

    def save_prescription_and_complete(self, *, consultation_id: str, doctor_id: str, prescription_payload: dict[str, Any]) -> dict[str, Any]:
        pid = f"rx_{consultation_id}"
        self.prescriptions[pid] = prescription_payload
        self.consultations[consultation_id]["status"] = "completed"
        return {"prescription_id": pid, "status": "completed", "completed_at": prescription_payload["completed_at"]}

    def has_idempotency_key(self, facility_id: str, idempotency_key: str) -> bool:
        return (facility_id, idempotency_key) in self.idempotency

    def record_idempotency_key(self, facility_id: str, idempotency_key: str, result_snapshot: dict[str, Any]) -> None:
        self.idempotency[(facility_id, idempotency_key)] = result_snapshot

    def get_idempotency_result(self, facility_id: str, idempotency_key: str) -> dict[str, Any] | None:
        return self.idempotency.get((facility_id, idempotency_key))

    def update_pharmacy_inventory(self, facility_id: str, ward_id: str, inventory_on_hand: dict[str, int], record_date: date) -> bool:
        self.inventory_updates.append({"facility_id": facility_id, "ward_id": ward_id, "inventory": inventory_on_hand, "date": record_date})
        return True

    def create_transfer_request(self, payload: dict[str, Any]) -> dict[str, Any]:
        tid = f"tr_{len(self.transfers) + 1}"
        rec = dict(payload)
        rec["transfer_id"] = tid
        rec["lat"] = 12.97 if payload["ward_id"] == "W01" else 13.02
        rec["lng"] = 77.59 if payload["ward_id"] == "W01" else 77.64
        self.transfers[tid] = rec
        return rec

    def list_open_transfer_requests(self, *, item_type: str | None = None) -> list[dict[str, Any]]:
        return [r for r in self.transfers.values() if r["status"] == "open" and (item_type is None or r["item_type"] == item_type)]

    def accept_transfer_atomic(self, *, deficit_transfer_id: str, surplus_transfer_id: str, quantity: int, actor_facility_id: str | None = None) -> dict[str, Any]:
        d = self.transfers.get(deficit_transfer_id)
        s = self.transfers.get(surplus_transfer_id)
        if not d or not s:
            raise NotFoundError("Transfer not found")
        if d["status"] != "open" or s["status"] != "open":
            raise ConflictError("Transfer already closed")
        if s["quantity"] < quantity:
            raise ConflictError("Insufficient surplus stock")
        s["quantity"] -= quantity
        d["status"] = "confirmed"
        return {"transfer_id": deficit_transfer_id, "surplus_transfer_id": surplus_transfer_id, "item_type": d["item_type"], "quantity_transferred": quantity, "from_facility_id": s["facility_id"], "to_facility_id": d["facility_id"], "status": "confirmed", "confirmed_at": datetime.now(timezone.utc)}

    def get_env_row(self, ward_id: str, record_date: date) -> dict[str, Any] | None:
        return self.env_rows.get((ward_id, record_date))

    def get_signal_row(self, ward_id: str, record_date: date) -> dict[str, Any] | None:
        return self.sig_rows.get((ward_id, record_date))

    def get_ward_baseline_averages(self, ward_id: str, target_date: date, lookback_days: int = 14) -> dict[str, float]:
        return {"rainfall_mm": 2.0, "humidity_pct": 55.0, "otc_paracetamol": 20.0}

    def upsert_demo_env_row(self, row: dict[str, Any], batch_id: str) -> None:
        self.env_rows[(row["ward_id"], row["record_date"])] = dict(row)

    def upsert_demo_signal_row(self, row: dict[str, Any], batch_id: str) -> None:
        self.sig_rows[(row["ward_id"], row["record_date"])] = dict(row)

    def save_demo_batch_snapshot(self, batch_id: str, snapshot: dict[str, Any]) -> None:
        self.demo_snapshots.append(snapshot)

    def pop_demo_batch_snapshots(self, batch_id: str | None = None) -> list[dict[str, Any]]:
        if batch_id is None:
            out = list(self.demo_snapshots)
            self.demo_snapshots.clear()
            return out
        matched = [s for s in self.demo_snapshots if s["batch_id"] == batch_id]
        self.demo_snapshots = [s for s in self.demo_snapshots if s["batch_id"] != batch_id]
        return matched

    def restore_env_row(self, ward_id: str, record_date: date, previous_row: dict[str, Any] | None) -> None:
        if previous_row is None:
            self.env_rows.pop((ward_id, record_date), None)
        else:
            self.env_rows[(ward_id, record_date)] = previous_row

    def restore_signal_row(self, ward_id: str, record_date: date, previous_row: dict[str, Any] | None) -> None:
        if previous_row is None:
            self.sig_rows.pop((ward_id, record_date), None)
        else:
            self.sig_rows[(ward_id, record_date)] = previous_row

    def get_forecast_summary(self, ward_id: str | None = None, disease: str | None = None) -> dict[str, Any]:
        return {"ward_id": ward_id, "disease": disease, "signal_rows": len(self.sig_rows), "ml_runs": self.forecast_calls}


class FakeMLClient(MLServiceClient):
    def __init__(self, provider: InMemoryProvider) -> None:
        super().__init__(base_url="http://mock-ml")
        self.provider = provider

    def recalculate_forecast(self, *, reason: str, ward_id: str | None = None, disease: str | None = None, batch_id: str | None = None) -> dict[str, Any]:
        self.provider.forecast_calls += 1
        return {"status": "recalculated", "reason": reason, "ward_id": ward_id, "disease": disease}


@pytest.fixture()
def env(monkeypatch):
    provider = InMemoryProvider()
    active_user = {
        "user": AuthenticatedUser(
            user_id="U1",
            role="patient",
            patient_id="P1",
            doctor_id="DOC_1",
            hospital_id="H01",
            facility_id="PHARM_1",
            facility_type="pharmacy",
            ward_id="W01",
        )
    }

    def fake_require_role(*roles: str):
        def _dep() -> AuthenticatedUser:
            u = active_user["user"]
            if u.role not in roles:
                raise fastapi.HTTPException(status_code=403, detail="Role denied")
            return u
        return _dep

    configure_provider(provider)
    configure_ml_client(FakeMLClient(provider))
    configure_role_dependency(fake_require_role)
    monkeypatch.setenv("OSRM_ENABLED", "false")
    monkeypatch.setenv("DEMO_API_KEY", "secret-demo-key")

    app = FastAPI()
    app.include_router(create_modules_router())
    client = TestClient(app)
    yield client, provider, active_user
    reset_runtime_hooks()


def test_full_clinical_and_demo_workflow(env) -> None:
    client, provider, active_user = env

    # 1. Triage assessment (non-diagnostic + emits anonymised signal without patient_id)
    r_tri = client.post(
        "/api/v1/triage/assess",
        json={
            "fever_duration_days": 3,
            "temperature_band": "high",
            "vector_pain_symptoms": {"retro_orbital_pain": True, "body_ache_or_joint_pain": "moderate"},
            "location": {"lat": 12.97, "lng": 77.59},
            "patient_id": "P1",
        },
    )
    assert r_tri.status_code == 200
    tri_data = r_tri.json()
    assert tri_data["signal_emitted"] is True
    assert "NOT a medical diagnosis" in tri_data["disclaimer"]
    assert all("patient_id" not in sig for sig in provider.emitted_signals)

    # 2. Routing & atomic bed hold (second hold returns 409 Conflict)
    r_route = client.get("/api/v1/routing/hospitals?lat=12.97&lng=77.59&need=icu")
    assert r_route.status_code == 200
    assert [h["hospital_id"] for h in r_route.json()["hospitals"]] == ["H01"]
    assert client.post("/api/v1/routing/reserve-bed", json={"hospital_id": "H01", "need": "icu"}).status_code == 201
    assert client.post("/api/v1/routing/reserve-bed", json={"hospital_id": "H01", "need": "icu"}).status_code == 409

    # 2b. Hospital capacity read/patch (role-locked to hospital_doctor)
    active_user["user"] = AuthenticatedUser(user_id="DOC_1", role="hospital_doctor", doctor_id="DOC_1", hospital_id="H01", ward_id="W01")
    r_cap = client.get("/api/v1/hospitals/my-capacity")
    assert r_cap.status_code == 200
    assert r_cap.json()["icu"]["held"] == 1
    assert client.patch("/api/v1/hospitals/my-capacity", json={"icu_occupied": 2}).status_code == 409
    assert client.patch("/api/v1/hospitals/my-capacity", json={"general_occupied": 32}).status_code == 200

    # 3. Book consultation -> doctor queue sees consent-gated summary -> complete closes consent
    active_user["user"] = AuthenticatedUser(user_id="U1", role="patient", patient_id="P1", ward_id="W01")
    r_docs = client.get("/api/v1/doctors/available?language=Hindi")
    assert r_docs.status_code == 200
    assert r_docs.json()["count"] == 1

    r_book = client.post(
        "/api/v1/consultations/book",
        json={"doctor_id": "DOC_1", "slot_id": "SLOT_1", "triage_session_id": tri_data["triage_session_id"]},
    )
    assert r_book.status_code == 201
    cid = r_book.json()["consultation_id"]
    assert client.post("/api/v1/consultations/book", json={"doctor_id": "DOC_1", "slot_id": "SLOT_1"}).status_code == 409

    active_user["user"] = AuthenticatedUser(user_id="DOC_1", role="hospital_doctor", doctor_id="DOC_1", hospital_id="H01", ward_id="W01")
    r_q1 = client.get("/api/v1/doctor/queue")
    assert r_q1.json()["queue"][0]["consent_active"] is True
    assert r_q1.json()["queue"][0]["triage_summary"] is not None

    r_done = client.post(
        f"/api/v1/consultations/{cid}/complete",
        json={"clinical_notes": "Follow-up hydration", "assessment_summary": "Febrile illness", "prescriptions": []},
    )
    assert r_done.status_code == 200
    assert r_done.json()["consent_closed"] is True
    assert client.get("/api/v1/doctor/queue").json()["queue"][0]["triage_summary"] is None

    # 4. Pharmacy offline idempotent sync + quarantine surfacing + ward spoof rejection
    active_user["user"] = AuthenticatedUser(user_id="PHARM_1", role="pharmacy_lab", facility_id="PHARM_1", facility_type="pharmacy", ward_id="W01")
    assert client.post(
        "/api/v1/pharmacy/daily-log",
        json={"idempotency_key": "k_spoof", "record_date": "2026-12-23", "ward_id": "W02", "otc_paracetamol": 5},
    ).status_code == 403

    provider.quarantine_next_metric = "otc_paracetamol"
    r_log = client.post(
        "/api/v1/pharmacy/daily-log",
        json={"entries": [{"idempotency_key": "k1", "record_date": "2026-12-23", "otc_paracetamol": 5000, "otc_ors": 12}]},
    )
    assert r_log.status_code == 200
    assert r_log.json()["results"][0]["status"] == "partial_quarantine"
    assert r_log.json()["results"][0]["quarantined_metrics"][0]["metric"] == "otc_paracetamol"

    # Replaying same key skips safely
    r_dup = client.post(
        "/api/v1/pharmacy/daily-log",
        json={"idempotency_key": "k1", "record_date": "2026-12-23", "otc_paracetamol": 5000},
    )
    assert r_dup.json()["duplicate_count"] == 1

    # 4b. Inter-facility stock rebalancing request -> match -> atomic accept
    r_def = client.post(
        "/api/v1/transfers/request",
        json={"request_type": "deficit", "item_type": "ors", "quantity": 20, "days_of_cover_remaining": 1.0},
    )
    assert r_def.status_code == 201
    active_user["user"] = AuthenticatedUser(user_id="PHARM_2", role="pharmacy_lab", facility_id="PHARM_2", facility_type="pharmacy", ward_id="W02")
    r_surp = client.post(
        "/api/v1/transfers/request",
        json={"request_type": "surplus", "item_type": "ors", "quantity": 40, "days_of_cover_remaining": 15.0, "daily_burn_rate": 4.0, "opt_in_buffer_sharing": True},
    )
    assert r_surp.status_code == 201
    r_match = client.get("/api/v1/transfers/matches?item_type=ors")
    assert r_match.status_code == 200
    assert r_match.json()["match_count"] == 1
    r_acc = client.post(
        f"/api/v1/transfers/{r_def.json()['transfer_id']}/accept",
        json={"surplus_transfer_id": r_surp.json()["transfer_id"], "quantity": 20},
    )
    assert r_acc.status_code == 200
    assert r_acc.json()["status"] == "confirmed"

    # 5. Demo presets + outbreak inject + reset (header-protected, zero fake overrides)
    with tempfile.TemporaryDirectory() as tmp:
        seed_dir = Path(tmp) / "seeds" / "sample_region"
        seed_dir.mkdir(parents=True)
        (seed_dir / "demo_presets.json").write_text(
            json.dumps([{"label": "Cluster A", "ward_id": "W01", "disease": "dengue", "severity": "high"}]),
            encoding="utf-8",
        )
        os.environ["HEALTHSYNC_REPO_ROOT"] = tmp
        try:
            r_pre = client.get("/api/v1/demo/presets")
            assert r_pre.status_code == 200
            assert r_pre.json()["region"] == "sample_region"
        finally:
            os.environ.pop("HEALTHSYNC_REPO_ROOT", None)

    assert client.post("/api/v1/demo/inject-outbreak", json={"ward_id": "W01", "disease": "dengue", "severity": "high"}).status_code == 403
    r_inj = client.post(
        "/api/v1/demo/inject-outbreak",
        headers={"X-Demo-Key": "secret-demo-key"},
        json={"ward_id": "W01", "disease": "dengue", "severity": "high", "target_date": "2026-12-22"},
    )
    assert r_inj.status_code == 200
    assert r_inj.json()["env_rows_modified"] == 6
    assert r_inj.json()["signal_rows_modified"] == 5
    assert r_inj.json()["ml_recalculate_status"] == "recalculated"

    r_rst = client.post("/api/v1/demo/reset", headers={"X-Demo-Key": "secret-demo-key"})
    assert r_rst.status_code == 200
    assert len(provider.env_rows) == 0
    assert len(provider.sig_rows) == 0
