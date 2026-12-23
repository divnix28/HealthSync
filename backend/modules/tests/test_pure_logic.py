"""Pure-logic unit tests for Member 4 modules (zero external deps beyond stdlib).

Run directly with:
    python3 -m unittest backend/modules/tests/test_pure_logic.py -v
"""

from __future__ import annotations

import json
import py_compile
import re
import sys
import tempfile
import time
import unittest
from datetime import date, datetime, timezone
from pathlib import Path

# Ensure scratch repo root is importable when executed directly
REPO_ROOT = Path(__file__).resolve().parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.modules.consultations.service import compute_consent_expiry, generate_jitsi_room_url
from backend.modules.contracts import MANDATORY_TRIAGE_DISCLAIMER
from backend.modules.demo.simulator import (
    build_outbreak_surge_rows,
    compute_cpcb_aqi,
    load_demo_presets,
    resolve_severity_multiplier,
)
from backend.modules.deps import ConflictError, NotFoundError, RegionBBox, ValidationDomainError
from backend.modules.geo_utils import (
    RouteEstimate,
    estimate_routes_batch,
    haversine_fallback_route,
    haversine_km,
    make_straight_geojson,
    validate_point_in_region,
)
from backend.modules.pharmacy.rebalancing import compute_safe_surplus_qty, match_stock_transfers
from backend.modules.routing.service import rank_hospitals, validate_capacity_patch
from backend.modules.triage.scorer import assert_non_diagnostic, evaluate_triage

MODULES_DIR = REPO_ROOT / "backend" / "modules"


class TestCityAgnosticAndSyntax(unittest.TestCase):
    def test_all_python_files_compile_cleanly(self) -> None:
        py_files = sorted(MODULES_DIR.rglob("*.py"))
        self.assertGreaterEqual(len(py_files), 15)
        for path in py_files:
            py_compile.compile(str(path), doraise=True)

    def test_zero_city_hardcoding_in_application_code(self) -> None:
        banned_tokens = [
            r"\bbhopal\b",
            r"\bbmc_\d*",
            r"\bbhojtal\b",
            r"upper\s+lake",
            r"\bjahangirabad\b",
            r"\barera\b",
            r"\bgovindpura\b",
            r"\bkolar\b",
            r"\b23\.10\b",
            r"\b23\.40\b",
            r"\b77\.25\b",
            r"\b77\.60\b",
            r"\b23\.2599\b",
            r"\b77\.4126\b",
        ]
        combined = re.compile("|".join(banned_tokens), re.IGNORECASE)
        for path in sorted(MODULES_DIR.rglob("*.py")):
            if "tests" in path.parts:
                continue
            text = path.read_text(encoding="utf-8")
            match = combined.search(text)
            self.assertIsNone(
                match,
                f"City-specific token {match.group(0)!r} found in {path.relative_to(REPO_ROOT)}"
                if match
                else "",
            )


class TestTriageScorer(unittest.TestCase):
    def test_mild_symptoms_self_care(self) -> None:
        res = evaluate_triage(
            {
                "fever_duration_days": 1,
                "temperature_band": "low_grade",
                "respiratory_symptoms": {"runny_nose_or_congestion": True, "sore_throat": True},
                "age_group": "adult",
            }
        )
        self.assertEqual(res.urgency_tier, "self_care_monitor")
        self.assertFalse(res.safety_floor_triggered)
        self.assertEqual(res.disclaimer, MANDATORY_TRIAGE_DISCLAIMER)
        self.assertEqual(res.surveillance_signals.get("triage_total"), 1)

    def test_moderate_persistent_fever_recommends_teleconsult(self) -> None:
        res = evaluate_triage(
            {
                "fever_duration_days": 3,
                "temperature_band": "moderate",
                "vector_pain_symptoms": {"body_ache_or_joint_pain": "moderate", "retro_orbital_pain": True},
                "age_group": "adult",
            }
        )
        self.assertEqual(res.urgency_tier, "tele_consult_recommended")
        self.assertFalse(res.safety_floor_triggered)
        self.assertEqual(res.surveillance_signals.get("triage_dengue"), 1)

    def test_red_flag_safety_floor_always_escalates(self) -> None:
        res = evaluate_triage(
            {
                "fever_duration_days": 0,
                "temperature_band": "none",
                "red_flag_signs": {"severe_breathing_distress": True},
            }
        )
        self.assertEqual(res.urgency_tier, "urgent_er_routing")
        self.assertTrue(res.safety_floor_triggered)
        self.assertIn("severe_breathing_distress", res.red_flags_triggered)
        self.assertGreaterEqual(res.risk_score, 85.0)
        self.assertEqual(res.surveillance_signals.get("triage_respiratory"), 1)

    def test_combined_high_fever_bleeding_and_dehydration_floor(self) -> None:
        r_bleed = evaluate_triage(
            {
                "fever_duration_days": 4,
                "temperature_band": "high",
                "red_flag_signs": {"bleeding_gums_or_nose": True},
            }
        )
        self.assertEqual(r_bleed.urgency_tier, "urgent_er_routing")
        self.assertIn("persistent_high_fever_with_bleeding_or_confusion", r_bleed.red_flags_triggered)

        r_dehyd = evaluate_triage(
            {
                "gi_dehydration_symptoms": {
                    "diarrhea_episodes_24h": 7,
                    "unable_to_keep_fluids": True,
                }
            }
        )
        self.assertEqual(r_dehyd.urgency_tier, "urgent_er_routing")
        self.assertIn("severe_dehydration", r_dehyd.red_flags_triggered)
        self.assertEqual(r_dehyd.surveillance_signals.get("triage_waterborne"), 1)

    def test_non_diagnostic_guardrail_blocks_diagnosis_text(self) -> None:
        with self.assertRaises(ValueError):
            assert_non_diagnostic("Based on your symptoms, you have dengue.")
        with self.assertRaises(ValueError):
            assert_non_diagnostic("You are diagnosed with pneumonia.")
        # Clean non-diagnostic guidance passes
        self.assertEqual(assert_non_diagnostic("Please consult a qualified doctor today."), "Please consult a qualified doctor today.")


class TestGeoAndRouting(unittest.TestCase):
    def test_dynamic_region_bbox_works_for_arbitrary_cities(self) -> None:
        bbox_alpha = RegionBBox(min_lat=12.80, max_lat=13.20, min_lng=77.45, max_lng=77.80, region_name="alpha", ward_count=100)
        validate_point_in_region(12.97, 77.59, bbox_alpha)
        with self.assertRaises(ValidationDomainError):
            validate_point_in_region(19.07, 72.87, bbox_alpha)

        bbox_beta = RegionBBox(min_lat=18.90, max_lat=19.30, min_lng=72.75, max_lng=73.05, region_name="beta", ward_count=60)
        validate_point_in_region(19.07, 72.87, bbox_beta)

    def test_geojson_coordinate_order_and_haversine_factor(self) -> None:
        line = make_straight_geojson(12.97, 77.59, 13.05, 77.65)
        self.assertEqual(line["type"], "LineString")
        # GeoJSON strictly expects [lng, lat]
        self.assertEqual(line["coordinates"][0], [77.59, 12.97])
        self.assertEqual(line["coordinates"][1], [77.65, 13.05])

        straight = haversine_km(12.97, 77.59, 13.05, 77.65)
        route = haversine_fallback_route(12.97, 77.59, 13.05, 77.65)
        self.assertAlmostEqual(route.distance_km, straight * 1.35, places=2)
        self.assertEqual(route.source, "haversine_fallback")

    def test_osrm_2s_hard_deadline_falls_back_cleanly(self) -> None:
        def slow_osrm(*args, **kwargs):
            time.sleep(3.0)
            raise RuntimeError("Should time out before returning")

        t0 = time.monotonic()
        routes, degraded = estimate_routes_batch(
            12.97,
            77.59,
            [{"id": "H1", "lat": 12.99, "lng": 77.61}, {"id": "H2", "lat": 13.02, "lng": 77.64}],
            hard_deadline_sec=0.3,
            cached_matrix={("W1", "H1"): {"distance_km": 3.4, "eta_minutes": 9.5}},
            origin_key="W1",
            osrm_fetcher=slow_osrm,
        )
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 1.0)
        self.assertTrue(degraded)
        self.assertEqual(routes["H1"].source, "cached_matrix")
        self.assertEqual(routes["H1"].eta_minutes, 9.5)
        self.assertEqual(routes["H2"].source, "haversine_fallback")

    def test_rank_hospitals_filters_zero_capacity_and_ranks_multi_factor(self) -> None:
        hospitals = [
            {
                "hospital_id": "H_FULL",
                "name": "Full Hospital",
                "ward_id": "W1",
                "lat": 12.971,
                "lng": 77.591,
                "icu_total": 10,
                "icu_occupied": 10,
                "icu_held": 0,
                "icu_available": 0,
            },
            {
                "hospital_id": "H_NEAR_OPEN",
                "name": "Near Open",
                "ward_id": "W1",
                "lat": 12.98,
                "lng": 77.60,
                "icu_total": 20,
                "icu_occupied": 8,
                "icu_held": 1,
                "icu_available": 11,
            },
            {
                "hospital_id": "H_FAR_CRAMPED",
                "name": "Far Cramped",
                "ward_id": "W3",
                "lat": 13.10,
                "lng": 77.72,
                "icu_total": 10,
                "icu_occupied": 9,
                "icu_held": 0,
                "icu_available": 1,
            },
        ]

        def fake_osrm(lat1, lng1, lat2, lng2, **kwargs):
            d = haversine_km(lat1, lng1, lat2, lng2) * 1.3
            return RouteEstimate(
                distance_km=round(d, 3),
                eta_minutes=round(d * 2.2, 2),
                source="osrm",
                route_geojson=make_straight_geojson(lat1, lng1, lat2, lng2),
            )

        ranked, degraded = rank_hospitals(
            origin_lat=12.97,
            origin_lng=77.59,
            need="icu",
            hospitals=hospitals,
            osrm_fetcher=fake_osrm,
        )
        self.assertFalse(degraded)
        self.assertEqual([h["hospital_id"] for h in ranked], ["H_NEAR_OPEN", "H_FAR_CRAMPED"])
        self.assertGreater(ranked[0]["optimization_score"], ranked[1]["optimization_score"])

    def test_validate_capacity_patch_guards_active_holds(self) -> None:
        current = {
            "general": {"total": 100, "occupied": 60, "held": 4},
            "icu": {"total": 20, "occupied": 15, "held": 3},
            "oxygen": {"total": 50, "occupied": 20, "held": 2},
        }
        # Valid update
        updates = validate_capacity_patch(current, {"icu_occupied": 17})
        self.assertEqual(updates, {"icu_occupied": 17})
        # Conflict: 18 occupied + 3 held > 20 total
        with self.assertRaises(ConflictError):
            validate_capacity_patch(current, {"icu_occupied": 18})


class TestConsultationsAndRebalancing(unittest.TestCase):
    def test_jitsi_room_uniqueness_and_consent_window(self) -> None:
        u1 = generate_jitsi_room_url("teleconsult")
        u2 = generate_jitsi_room_url("teleconsult")
        self.assertTrue(u1.startswith("https://meet.jit.si/teleconsult-"))
        self.assertNotEqual(u1, u2)

        naive_end = datetime(2026, 6, 1, 10, 30)
        exp = compute_consent_expiry(naive_end, grace_minutes=30)
        self.assertEqual(exp.tzinfo, timezone.utc)
        self.assertEqual(exp, datetime(2026, 6, 1, 11, 0, tzinfo=timezone.utc))

    def test_safe_surplus_respects_opt_in_and_reserve_buffer(self) -> None:
        self.assertEqual(
            compute_safe_surplus_qty(
                {"quantity": 100, "opt_in_buffer_sharing": False, "days_of_cover_remaining": 20.0},
                min_donor_cover_days=5.0,
            ),
            0,
        )
        self.assertEqual(
            compute_safe_surplus_qty(
                {"quantity": 100, "opt_in_buffer_sharing": True, "days_of_cover_remaining": 4.0},
                min_donor_cover_days=5.0,
            ),
            0,
        )
        self.assertEqual(
            compute_safe_surplus_qty(
                {"quantity": 100, "opt_in_buffer_sharing": True, "days_of_cover_remaining": 15.0, "daily_burn_rate": 5.0},
                min_donor_cover_days=5.0,
            ),
            50,
        )

    def test_stock_matcher_prioritizes_urgency_and_nearest_peer(self) -> None:
        reqs = [
            {
                "transfer_id": "DEF_URGENT",
                "facility_id": "F_A",
                "ward_id": "W1",
                "request_type": "deficit",
                "item_type": "oxygen_cylinders",
                "quantity": 30,
                "days_of_cover_remaining": 0.5,
                "lat": 12.97,
                "lng": 77.59,
                "status": "open",
            },
            {
                "transfer_id": "DEF_UNMATCHED",
                "facility_id": "F_B",
                "ward_id": "W2",
                "request_type": "deficit",
                "item_type": "inhalers",
                "quantity": 25,
                "days_of_cover_remaining": 2.0,
                "lat": 12.98,
                "lng": 77.60,
                "status": "open",
            },
            {
                "transfer_id": "SURP_NEAR",
                "facility_id": "F_C",
                "ward_id": "W1",
                "request_type": "surplus",
                "item_type": "oxygen_cylinders",
                "quantity": 40,
                "days_of_cover_remaining": 15.0,
                "daily_burn_rate": 4.0,
                "opt_in_buffer_sharing": True,
                "lat": 12.975,
                "lng": 77.595,
                "status": "open",
            },
            {
                "transfer_id": "SURP_FAR",
                "facility_id": "F_D",
                "ward_id": "W9",
                "request_type": "surplus",
                "item_type": "oxygen_cylinders",
                "quantity": 60,
                "days_of_cover_remaining": 20.0,
                "daily_burn_rate": 4.0,
                "opt_in_buffer_sharing": True,
                "lat": 13.15,
                "lng": 77.75,
                "status": "open",
            },
        ]
        matches, unmatched = match_stock_transfers(reqs, enable_osrm=False)
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]["from_facility_id"], "F_C")
        self.assertEqual(matches[0]["to_facility_id"], "F_A")
        self.assertEqual(matches[0]["recommended_quantity"], 30)
        self.assertGreaterEqual(matches[0]["donor_days_of_cover_after"], 5.0)
        self.assertEqual(unmatched, ["DEF_UNMATCHED"])


class TestDemoSimulator(unittest.TestCase):
    def test_cpcb_aqi_and_severity(self) -> None:
        self.assertEqual(resolve_severity_multiplier("moderate"), 1.0)
        self.assertEqual(resolve_severity_multiplier("high"), 1.75)
        self.assertEqual(resolve_severity_multiplier("severe"), 2.5)
        self.assertEqual(resolve_severity_multiplier(1.5), 1.5)
        with self.assertRaises(ValidationDomainError):
            resolve_severity_multiplier(9.9)
        aqi = compute_cpcb_aqi(pm25=120.0, pm10=200.0)
        self.assertAlmostEqual(aqi, 300.0, places=1)

    def test_outbreak_surge_matches_member1_lag_windows_and_totals(self) -> None:
        target = date(2026, 8, 15)
        for disease, exp_env_len, exp_sig_len, pos_col in (
            ("dengue", 6, 5, "lab_positive_dengue"),
            ("waterborne", 4, 4, "lab_positive_waterborne"),
            ("respiratory", 3, 4, "lab_positive_respiratory"),
        ):
            env_rows, sig_rows, touched = build_outbreak_surge_rows(
                ward_id="REG_07",
                disease=disease,
                severity_multiplier=1.75,
                target_date=target,
                batch_id="demo_test123",
                existing_env_by_date={},
                existing_sig_by_date={},
                baseline={},
            )
            self.assertEqual(len(env_rows), exp_env_len)
            self.assertEqual(len(sig_rows), exp_sig_len)
            self.assertTrue(all(r["source"] == "demo_inject:demo_test123" for r in env_rows))
            self.assertEqual(touched[-1], target)
            for s in sig_rows:
                self.assertEqual(
                    s["triage_total"],
                    s["triage_dengue"] + s["triage_respiratory"] + s["triage_waterborne"],
                )
                self.assertEqual(
                    s["hospital_admissions_total"],
                    s["hospital_admissions_dengue"]
                    + s["hospital_admissions_respiratory"]
                    + s["hospital_admissions_waterborne"],
                )
                positives = (
                    s["lab_positive_dengue"]
                    + s["lab_positive_respiratory"]
                    + s["lab_positive_waterborne"]
                )
                self.assertGreaterEqual(s["lab_tests_total"], positives)
                self.assertGreater(s[pos_col], 1)

    def test_load_demo_presets_and_block_path_traversal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            region_dir = root / "seeds" / "sample_city"
            region_dir.mkdir(parents=True)
            (region_dir / "demo_presets.json").write_text(
                json.dumps([{"label": "Cluster A", "ward_id": "S_01", "disease": "dengue", "severity": "high"}]),
                encoding="utf-8",
            )
            loaded = load_demo_presets(region_hint="sample_city", repo_root=root)
            self.assertEqual(loaded["region"], "sample_city")
            self.assertEqual(loaded["source_file"], "/seeds/sample_city/demo_presets.json")
            self.assertEqual(len(loaded["presets"]), 1)

            with self.assertRaises(ValidationDomainError):
                load_demo_presets(region_hint="../../etc", repo_root=root)

            with self.assertRaises(NotFoundError):
                load_demo_presets(region_hint="missing_city", repo_root=root)


if __name__ == "__main__":
    unittest.main()
