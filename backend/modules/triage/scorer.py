"""Hybrid clinical symptom risk scorer with deterministic red-flag safety floor.

Design guarantees:
  1. Weighted multi-domain clinical symptom risk score (0–100) for routine urgency
     stratification (`self_care_monitor` vs `tele_consult_recommended` vs `urgent_er_routing`).
  2. Hard deterministic red-flag safety floor: severe breathing distress, persistent
     high fever with bleeding/confusion, severe dehydration, chest pain, SpO2 < 92%,
     or unresponsiveness/seizure ALWAYS escalate to `urgent_er_routing`.
  3. Zero diagnostic language guardrail: output strings are checked against banned
     diagnostic phrases so the API never claims "you have dengue/etc.".
  4. Separate internal syndromic surveillance bucket (`triage_dengue`,
     `triage_respiratory`, `triage_waterborne`) mapped strictly to Member 1's
     `analytics_signals_daily` column names for anonymised feedback only.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from ..contracts import MANDATORY_TRIAGE_DISCLAIMER

# Strict thresholds for routine weighted risk score (0..100)
TELE_CONSULT_THRESHOLD = 28.0
URGENT_ER_THRESHOLD = 62.0

# Weighted clinical scoring coefficients (non-diagnostic urgency estimation)
_TEMP_WEIGHTS: dict[str, float] = {
    "none": 0.0,
    "low_grade": 6.0,
    "moderate": 13.0,
    "high": 22.0,
    "very_high": 30.0,
}

_SEVERITY_MULT: dict[str, float] = {
    "none": 0.0,
    "mild": 0.35,
    "moderate": 0.7,
    "severe": 1.0,
}

_AGE_MODIFIER: dict[str, float] = {
    "infant": 14.0,
    "child": 6.0,
    "adult": 0.0,
    "older_adult": 10.0,
}

# Banned diagnostic phrasing checked on every patient/clinician output text
_DIAGNOSTIC_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\byou\s+have\s+(dengue|malaria|typhoid|cholera|covid|pneumonia|asthma|flu|influenza|respiratory|waterborne)\b", re.I),
    re.compile(r"\bdiagnosed\s+with\b", re.I),
    re.compile(r"\bconfirmed\s+(case\s+of|dengue|respiratory|waterborne)\b", re.I),
    re.compile(r"\bsuffering\s+from\b", re.I),
    re.compile(r"\bpositive\s+for\s+(dengue|respiratory|waterborne)\b", re.I),
)


@dataclass(frozen=True)
class TriageEvaluation:
    """Output of hybrid symptom risk evaluation."""

    urgency_tier: str
    risk_score: float
    safety_floor_triggered: bool
    red_flags_triggered: list[str]
    patient_guidance: str
    recommended_action: str
    disclaimer: str
    clinical_summary: dict[str, Any]
    # Strictly internal surveillance signal metrics (never exposed as diagnosis to patient)
    surveillance_signals: dict[str, int]


def assert_non_diagnostic(text: str) -> str:
    """Medical liability guardrail verifying no diagnostic claim leaks into text."""
    for pat in _DIAGNOSTIC_PATTERNS:
        if pat.search(text):
            raise ValueError(
                f"Medical liability guardrail triggered: disallowed diagnostic phrase matched ({pat.pattern})."
            )
    return text


def _get(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _evaluate_red_flags(
    *,
    fever_duration_days: int,
    temperature_band: str,
    respiratory: Any,
    gi: Any,
    red_flags: Any,
) -> list[str]:
    """Deterministic clinical red-flag safety floor.

    Any triggered item forces immediate escalation to `urgent_er_routing`.
    """
    triggered: list[str] = []

    if _get(red_flags, "severe_breathing_distress", False):
        triggered.append("severe_breathing_distress")
    if _get(respiratory, "shortness_of_breath", "none") == "severe":
        if "severe_breathing_distress" not in triggered:
            triggered.append("severe_breathing_distress")

    if _get(red_flags, "persistent_high_fever_with_bleeding", False):
        triggered.append("persistent_high_fever_with_bleeding")

    has_bleeding = bool(_get(red_flags, "bleeding_gums_or_nose", False))
    if has_bleeding:
        triggered.append("bleeding_gums_or_nose")

    has_confusion = bool(_get(red_flags, "confusion_or_altered_mental_status", False))
    if has_confusion:
        triggered.append("confusion_or_altered_mental_status")

    # Combined persistent high fever escalation rule
    if (
        temperature_band in ("high", "very_high")
        and fever_duration_days >= 3
        and (has_bleeding or has_confusion)
        and "persistent_high_fever_with_bleeding_or_confusion" not in triggered
    ):
        triggered.append("persistent_high_fever_with_bleeding_or_confusion")

    if _get(red_flags, "severe_dehydration", False):
        triggered.append("severe_dehydration")
    if (
        _get(gi, "unable_to_keep_fluids", False)
        and (
            _get(gi, "dark_or_minimal_urine", False)
            or _get(gi, "dizziness_on_standing", False)
            or int(_get(gi, "diarrhea_episodes_24h", 0)) >= 6
            or int(_get(gi, "vomiting_episodes_24h", 0)) >= 5
        )
        and "severe_dehydration" not in triggered
    ):
        triggered.append("severe_dehydration")

    if _get(red_flags, "chest_pain_or_pressure", False):
        triggered.append("chest_pain_or_pressure")
    if _get(red_flags, "oxygen_saturation_below_92", False):
        triggered.append("oxygen_saturation_below_92")
    if _get(red_flags, "unresponsive_or_seizure", False):
        triggered.append("unresponsive_or_seizure")

    return triggered


def _compute_weighted_risk_score(
    *,
    fever_duration_days: int,
    temperature_band: str,
    respiratory: Any,
    gi: Any,
    vector_pain: Any,
    age_group: str,
    has_comorbidities: bool,
    pregnant: bool,
) -> tuple[float, dict[str, float]]:
    """Compute continuous weighted symptom risk score (0–100) and domain sub-scores."""
    # Fever contribution
    fever_score = _TEMP_WEIGHTS.get(temperature_band, 0.0)
    if fever_duration_days >= 5:
        fever_score += 14.0
    elif fever_duration_days >= 3:
        fever_score += 8.0
    elif fever_duration_days >= 1:
        fever_score += 3.0

    # Respiratory symptom cluster score
    resp_cough = _SEVERITY_MULT.get(str(_get(respiratory, "cough", "none")), 0.0) * 8.0
    resp_sob = _SEVERITY_MULT.get(str(_get(respiratory, "shortness_of_breath", "none")), 0.0) * 24.0
    resp_wheeze = 9.0 if _get(respiratory, "wheezing", False) else 0.0
    resp_chest = 8.0 if _get(respiratory, "chest_tightness", False) else 0.0
    resp_throat = 2.5 if _get(respiratory, "sore_throat", False) else 0.0
    resp_congestion = 2.0 if _get(respiratory, "runny_nose_or_congestion", False) else 0.0
    resp_score = resp_cough + resp_sob + resp_wheeze + resp_chest + resp_throat + resp_congestion

    # GI / hydration cluster score
    diarrhea = min(int(_get(gi, "diarrhea_episodes_24h", 0)), 20)
    vomiting = min(int(_get(gi, "vomiting_episodes_24h", 0)), 20)
    gi_abd = _SEVERITY_MULT.get(str(_get(gi, "abdominal_pain", "none")), 0.0) * 8.0
    gi_fluids = 14.0 if _get(gi, "unable_to_keep_fluids", False) else 0.0
    gi_urine = 10.0 if _get(gi, "dark_or_minimal_urine", False) else 0.0
    gi_dizzy = 9.0 if _get(gi, "dizziness_on_standing", False) else 0.0
    gi_score = min(diarrhea * 2.4, 20.0) + min(vomiting * 2.8, 18.0) + gi_abd + gi_fluids + gi_urine + gi_dizzy

    # Systemic / vector-compatible symptom cluster score (non-diagnostic)
    vec_ache = _SEVERITY_MULT.get(str(_get(vector_pain, "body_ache_or_joint_pain", "none")), 0.0) * 10.0
    vec_eye = 9.0 if _get(vector_pain, "retro_orbital_pain", False) else 0.0
    vec_rash = 8.0 if _get(vector_pain, "skin_rash", False) else 0.0
    vec_chills = 5.0 if _get(vector_pain, "chills", False) else 0.0
    vec_fatigue = _SEVERITY_MULT.get(str(_get(vector_pain, "fatigue", "none")), 0.0) * 6.0
    vec_score = vec_ache + vec_eye + vec_rash + vec_chills + vec_fatigue

    # Vulnerability modifiers
    vulnerability = _AGE_MODIFIER.get(age_group, 0.0)
    if has_comorbidities:
        vulnerability += 9.0
    if pregnant:
        vulnerability += 10.0

    # Combine with mild synergy when systemic fever co-occurs with another active cluster
    active_clusters = sum(1 for s in (resp_score, gi_score, vec_score) if s >= 8.0)
    synergy = 4.0 if (fever_score >= 12.0 and active_clusters >= 1) else 0.0
    if active_clusters >= 2:
        synergy += 5.0

    raw_total = fever_score + resp_score + gi_score + vec_score + vulnerability + synergy
    total = round(min(max(raw_total, 0.0), 100.0), 2)
    domain_scores = {
        "fever": round(fever_score, 2),
        "respiratory": round(resp_score, 2),
        "gi_hydration": round(gi_score, 2),
        "systemic_vector": round(vec_score, 2),
        "vulnerability": round(vulnerability, 2),
    }
    return total, domain_scores


def _compute_surveillance_signals(
    *,
    fever_score: float,
    resp_score: float,
    gi_score: float,
    vec_score: float,
    safety_flags: list[str],
) -> dict[str, int]:
    """Map symptom domains into anonymised syndromic counters matching Member 1's schema.

    These counts are strictly for aggregate ward-level surveillance via
    `emit_anonymised_signal()` and are NEVER returned to the patient as a diagnosis.
    """
    signals: dict[str, int] = {}

    dengue_weight = vec_score + (0.6 * fever_score if fever_score >= 10.0 else 0.0)
    if "bleeding_gums_or_nose" in safety_flags or "persistent_high_fever_with_bleeding" in safety_flags:
        dengue_weight += 12.0

    resp_weight = resp_score
    if "severe_breathing_distress" in safety_flags or "oxygen_saturation_below_92" in safety_flags:
        resp_weight += 10.0

    water_weight = gi_score
    if "severe_dehydration" in safety_flags:
        water_weight += 10.0

    ranked = [
        ("triage_dengue", dengue_weight),
        ("triage_respiratory", resp_weight),
        ("triage_waterborne", water_weight),
    ]
    best_metric, best_val = max(ranked, key=lambda item: item[1])
    if best_val >= 8.0:
        signals[best_metric] = 1
    signals["triage_total"] = 1
    return signals


def evaluate_triage(payload: Any) -> TriageEvaluation:
    """Evaluate structured symptom payload safely without emitting any medical diagnosis."""
    fever_duration_days = int(_get(payload, "fever_duration_days", 0))
    temperature_band = str(_get(payload, "temperature_band", "none"))
    respiratory = _get(payload, "respiratory_symptoms", {})
    gi = _get(payload, "gi_dehydration_symptoms", {})
    vector_pain = _get(payload, "vector_pain_symptoms", {})
    red_flags = _get(payload, "red_flag_signs", {})
    age_group = str(_get(payload, "age_group", "adult"))
    has_comorbidities = bool(_get(payload, "has_comorbidities", False))
    pregnant = bool(_get(payload, "pregnant", False))

    triggered_flags = _evaluate_red_flags(
        fever_duration_days=fever_duration_days,
        temperature_band=temperature_band,
        respiratory=respiratory,
        gi=gi,
        red_flags=red_flags,
    )
    risk_score, domains = _compute_weighted_risk_score(
        fever_duration_days=fever_duration_days,
        temperature_band=temperature_band,
        respiratory=respiratory,
        gi=gi,
        vector_pain=vector_pain,
        age_group=age_group,
        has_comorbidities=has_comorbidities,
        pregnant=pregnant,
    )

    safety_floor_triggered = len(triggered_flags) > 0
    if safety_floor_triggered:
        urgency_tier = "urgent_er_routing"
        risk_score = max(risk_score, 85.0)
    elif risk_score >= URGENT_ER_THRESHOLD:
        urgency_tier = "urgent_er_routing"
    elif risk_score >= TELE_CONSULT_THRESHOLD or fever_duration_days >= 3:
        urgency_tier = "tele_consult_recommended"
    else:
        urgency_tier = "self_care_monitor"

    symptom_groups_present: list[str] = []
    if domains["fever"] > 0:
        symptom_groups_present.append("elevated_temperature")
    if domains["respiratory"] >= 2.0:
        symptom_groups_present.append("respiratory_symptoms")
    if domains["gi_hydration"] >= 2.0:
        symptom_groups_present.append("gi_and_hydration_symptoms")
    if domains["systemic_vector"] >= 2.0:
        symptom_groups_present.append("body_ache_or_skin_symptoms")

    notes_for_clinician: list[str] = []
    if safety_floor_triggered:
        notes_for_clinician.append(
            "Safety floor escalation triggered due to warning signs: " + ", ".join(triggered_flags)
        )
    if fever_duration_days > 0 or temperature_band != "none":
        notes_for_clinician.append(
            f"Reported temperature band '{temperature_band}' for {fever_duration_days} day(s)."
        )
    if int(_get(gi, "diarrhea_episodes_24h", 0)) > 0 or int(_get(gi, "vomiting_episodes_24h", 0)) > 0:
        notes_for_clinician.append(
            f"GI episodes (24h): diarrhea={int(_get(gi, 'diarrhea_episodes_24h', 0))}, "
            f"vomiting={int(_get(gi, 'vomiting_episodes_24h', 0))}."
        )
    if _get(respiratory, "wheezing", False) or _get(respiratory, "shortness_of_breath", "none") != "none":
        notes_for_clinician.append(
            f"Breathing effort noted (shortness_of_breath={_get(respiratory, 'shortness_of_breath', 'none')}, "
            f"wheezing={bool(_get(respiratory, 'wheezing', False))})."
        )
    if _get(vector_pain, "retro_orbital_pain", False) or _get(vector_pain, "skin_rash", False):
        notes_for_clinician.append(
            f"Associated systemic markers: retro_orbital_pain={bool(_get(vector_pain, 'retro_orbital_pain', False))}, "
            f"skin_rash={bool(_get(vector_pain, 'skin_rash', False))}."
        )
    if has_comorbidities:
        notes_for_clinician.append("Patient reported pre-existing comorbidities.")
    if pregnant:
        notes_for_clinician.append("Patient reported current pregnancy.")

    if urgency_tier == "urgent_er_routing":
        patient_guidance = (
            "Your responses indicate warning signs or a high symptom burden that warrants prompt "
            "in-person emergency evaluation. Please use hospital routing to reach the nearest "
            "equipped facility right away."
        )
        recommended_action = "Proceed immediately to emergency care routing and consider reserving capacity en route."
        recommended_care_window = "Immediate (emergency evaluation)"
    elif urgency_tier == "tele_consult_recommended":
        patient_guidance = (
            "Your symptoms warrant evaluation by a qualified doctor soon so they can assess you "
            "properly and advise next steps. Keep hydrated, rest, and monitor for any warning signs."
        )
        recommended_action = "Book a video tele-consultation with an available doctor today."
        recommended_care_window = "Within 12–24 hours"
    else:
        patient_guidance = (
            "Your current symptom profile appears low-urgency for routine monitoring. Rest, maintain "
            "adequate fluids, and re-run triage or contact a doctor if symptoms persist or worsen."
        )
        recommended_action = "Monitor symptoms at home and re-assess if fever lasts beyond 2 days or new signs appear."
        recommended_care_window = "Self-monitoring (re-assess in 24–48 hours)"

    fever_summary = (
        "No fever reported"
        if temperature_band == "none" and fever_duration_days == 0
        else f"{temperature_band.replace('_', ' ')} temperature ({fever_duration_days} day(s))"
    )

    # Run medical liability guardrail over every generated prose field
    assert_non_diagnostic(patient_guidance)
    assert_non_diagnostic(recommended_action)
    assert_non_diagnostic(MANDATORY_TRIAGE_DISCLAIMER)
    for note in notes_for_clinician:
        assert_non_diagnostic(note)

    clinical_summary = {
        "urgency_tier": urgency_tier,
        "risk_score": risk_score,
        "fever_summary": fever_summary,
        "symptom_groups_present": symptom_groups_present,
        "red_flags_triggered": triggered_flags,
        "safety_floor_triggered": safety_floor_triggered,
        "age_group": age_group,
        "has_comorbidities": has_comorbidities,
        "recommended_care_window": recommended_care_window,
        "notes_for_clinician": notes_for_clinician,
    }

    surveillance_signals = _compute_surveillance_signals(
        fever_score=domains["fever"],
        resp_score=domains["respiratory"],
        gi_score=domains["gi_hydration"],
        vec_score=domains["systemic_vector"],
        safety_flags=triggered_flags,
    )

    return TriageEvaluation(
        urgency_tier=urgency_tier,
        risk_score=risk_score,
        safety_floor_triggered=safety_floor_triggered,
        red_flags_triggered=triggered_flags,
        patient_guidance=patient_guidance,
        recommended_action=recommended_action,
        disclaimer=MANDATORY_TRIAGE_DISCLAIMER,
        clinical_summary=clinical_summary,
        surveillance_signals=surveillance_signals,
    )
