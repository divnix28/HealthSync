"""Async Telegram conversation handlers for HealthSync Patient Care Bot.

Flow:
  1. Language switcher (English / हिंदी) stored per chat session (`context.user_data`).
  2. City-neutral location capture: live GPS (`resolve-ward`), region default fallback
     (`region-meta`), OR typed locality search (`wards/search`) mapped silently to
     canonical `ward_id`.
  3. Guided non-diagnostic triage covering strictly the 3 target domains
     (`dengue`, `respiratory`, `waterborne`) plus safety-floor warning signs.
  4. Outcome actions:
     - `self_care_monitor` / `tele_consult_recommended` -> `GET /api/v1/doctors/available`
     - `urgent_er_routing` -> `GET /api/v1/routing/hospitals` + 1-tap `POST /api/v1/routing/reserve-bed`
       with HTTP 409 Conflict auto-refresh handling.
"""

from __future__ import annotations

import html
import logging
from datetime import datetime
from typing import Any

from telegram import ReplyKeyboardRemove, Update
from telegram.ext import (
    CallbackQueryHandler,
    CommandHandler,
    ContextTypes,
    ConversationHandler,
    MessageHandler,
    filters,
)

from .api_client import ApiClientError, HealthSyncApiClient
from .config import BotConfig
from .i18n import (
    DEFAULT_LANGUAGE,
    LANGUAGE_API_NAME,
    NEED_LABELS,
    t,
)
from .keyboards import (
    age_keyboard,
    emergency_actions_keyboard,
    fever_keyboard,
    gi_keyboard,
    language_keyboard,
    locality_results_keyboard,
    location_reply_keyboard,
    post_tele_keyboard,
    red_flags_keyboard,
    resp_keyboard,
    vector_keyboard,
)

logger = logging.getLogger(__name__)

# Conversation states
(
    STATE_LANG,
    STATE_LOCATION,
    STATE_AGE,
    STATE_FEVER,
    STATE_VECTOR,
    STATE_RESP,
    STATE_GI,
    STATE_RED_FLAGS,
) = range(8)


def _get_lang(context: ContextTypes.DEFAULT_TYPE) -> str:
    lang = context.user_data.get("lang")
    return lang if lang in ("en", "hi") else DEFAULT_LANGUAGE


def _get_api(context: ContextTypes.DEFAULT_TYPE) -> HealthSyncApiClient:
    return context.application.bot_data["api_client"]


def _get_config(context: ContextTypes.DEFAULT_TYPE) -> BotConfig:
    return context.application.bot_data["config"]


def _reset_triage_draft(context: ContextTypes.DEFAULT_TYPE) -> None:
    context.user_data["triage"] = {
        "age_group": "adult",
        "temperature_band": "none",
        "fever_duration_days": 0,
        "vector_flags": set(),
        "resp_flags": set(),
        "gi_flags": set(),
        "red_flags": set(),
    }


def _format_api_error(lang: str, exc: ApiClientError) -> str:
    if exc.is_unreachable:
        return t(lang, "error_unreachable")
    if exc.status_code in (409, 422, 400, 404):
        return t(lang, "error_validation", status=exc.status_code, detail=exc.detail)
    return t(lang, "error_generic")


def _format_slot_short(iso_value: str | None) -> str:
    if not iso_value:
        return "TBD"
    try:
        dt = datetime.fromisoformat(iso_value.replace("Z", "+00:00"))
        return dt.strftime("%d %b, %H:%M")
    except ValueError:
        return iso_value[:16]


def _infer_default_need(red_flags: list[str], risk_score: float) -> str:
    flag_set = set(red_flags)
    if "oxygen_saturation_below_92" in flag_set:
        return "oxygen"
    if (
        "severe_breathing_distress" in flag_set
        or "chest_pain_or_pressure" in flag_set
        or "unresponsive_or_seizure" in flag_set
        or "persistent_high_fever_with_bleeding" in flag_set
        or "persistent_high_fever_with_bleeding_or_confusion" in flag_set
        or risk_score >= 75.0
    ):
        return "icu"
    return "general"


def _build_triage_payload(context: ContextTypes.DEFAULT_TYPE) -> dict[str, Any]:
    """Construct exact `TriageAssessRequest` payload matching backend `extra="forbid"`."""
    draft = context.user_data.get("triage", {})
    loc = context.user_data.get("location", {})
    temp_band = str(draft.get("temperature_band", "none"))
    vec: set[str] = set(draft.get("vector_flags", set()))
    resp: set[str] = set(draft.get("resp_flags", set()))
    gi: set[str] = set(draft.get("gi_flags", set()))
    rf: set[str] = set(draft.get("red_flags", set()))

    coords = loc.get("coords")
    payload: dict[str, Any] = {
        "fever_duration_days": 0 if temp_band == "none" else 2,
        "temperature_band": temp_band,
        "respiratory_symptoms": {
            "cough": "moderate" if "cough" in resp else "none",
            "sore_throat": "sore_throat" in resp,
            "runny_nose_or_congestion": False,
            "wheezing": "wheezing" in resp,
            "shortness_of_breath": "moderate" if "shortness_of_breath" in resp else "none",
            "chest_tightness": "chest_tightness" in resp,
        },
        "gi_dehydration_symptoms": {
            "diarrhea_episodes_24h": 4 if "diarrhea" in gi else 0,
            "vomiting_episodes_24h": 3 if "vomiting" in gi else 0,
            "abdominal_pain": "moderate" if "abdominal_pain" in gi else "none",
            "unable_to_keep_fluids": "unable_to_keep_fluids" in gi,
            "dark_or_minimal_urine": "dark_or_minimal_urine" in gi,
            "dizziness_on_standing": "dizziness_on_standing" in gi,
        },
        "vector_pain_symptoms": {
            "body_ache_or_joint_pain": "moderate" if "body_ache" in vec else "none",
            "retro_orbital_pain": "retro_orbital_pain" in vec,
            "skin_rash": "skin_rash" in vec,
            "chills": "chills" in vec,
            "fatigue": "mild" if "body_ache" in vec else "none",
        },
        "red_flag_signs": {
            "severe_breathing_distress": "severe_breathing_distress" in rf,
            "persistent_high_fever_with_bleeding": "persistent_high_fever_with_bleeding" in rf,
            "confusion_or_altered_mental_status": "confusion_or_altered_mental_status" in rf,
            "severe_dehydration": "severe_dehydration" in rf,
            "chest_pain_or_pressure": "chest_pain_or_pressure" in rf,
            "bleeding_gums_or_nose": "bleeding_gums_or_nose" in rf,
            "oxygen_saturation_below_92": "oxygen_saturation_below_92" in rf,
            "unresponsive_or_seizure": "unresponsive_or_seizure" in rf,
        },
        "age_group": str(draft.get("age_group", "adult")),
        "has_comorbidities": False,
        "pregnant": False,
        "ward_id": str(loc["ward_id"]),
    }
    if isinstance(coords, dict) and "lat" in coords and "lng" in coords:
        payload["location"] = {"lat": float(coords["lat"]), "lng": float(coords["lng"])}
    return payload


async def _prompt_location(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    lang = _get_lang(context)
    msg = update.effective_message
    if msg:
        await msg.reply_text(t(lang, "disclaimer"))
        await msg.reply_text(
            t(lang, "ask_location"),
            reply_markup=location_reply_keyboard(lang),
        )
    return STATE_LOCATION


async def _prompt_age(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    lang = _get_lang(context)
    msg = update.effective_message
    if msg:
        await msg.reply_text(t(lang, "ask_age"), reply_markup=age_keyboard(lang))
    return STATE_AGE


async def _apply_region_fallback(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    *,
    show_notice: bool = True,
) -> int | None:
    lang = _get_lang(context)
    api = _get_api(context)
    msg = update.effective_message
    try:
        meta = await api.get_region_meta()
        centroid = meta.get("centroid") or {}
        lat = float(centroid["lat"])
        lng = float(centroid["lng"])
        region_name = str(meta.get("region_name") or "your region")
        resolved = await api.resolve_ward(lat, lng)
        ward_id = str(resolved.get("ward_id") or "").strip()
        if not ward_id:
            if msg:
                await msg.reply_text(t(lang, "no_locality_match"))
            return STATE_LOCATION
        label = (
            str(resolved.get("locality_name") or "").strip()
            or str(resolved.get("display_name") or "").strip()
            or str(resolved.get("ward_name") or "").strip()
            or f"{region_name} center"
        )
        context.user_data["location"] = {
            "ward_id": ward_id,
            "label": label,
            "coords": {"lat": lat, "lng": lng},
            "source": "region_fallback",
        }
        if msg:
            await msg.reply_text(
                t(lang, "location_confirmed", label=label),
                reply_markup=ReplyKeyboardRemove(),
            )
            if show_notice:
                await msg.reply_text(
                    t(lang, "location_fallback_notice", region_name=region_name)
                )
        _reset_triage_draft(context)
        return await _prompt_age(update, context)
    except (ApiClientError, KeyError, TypeError, ValueError) as exc:
        logger.warning("Region fallback failed: %s", exc)
        if msg:
            detail = (
                _format_api_error(lang, exc)
                if isinstance(exc, ApiClientError)
                else t(lang, "error_unreachable")
            )
            await msg.reply_text(detail)
        return STATE_LOCATION


# ---------------------------------------------------------------------------
# Entry commands
# ---------------------------------------------------------------------------

async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    if update.callback_query:
        await update.callback_query.answer()
    msg = update.effective_message
    if msg:
        await msg.reply_text(
            t(DEFAULT_LANGUAGE, "choose_language"),
            reply_markup=language_keyboard(),
        )
    return STATE_LANG


async def cmd_language(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    return await cmd_start(update, context)


async def cmd_check(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    if update.callback_query:
        await update.callback_query.answer()
    _reset_triage_draft(context)
    return await _prompt_location(update, context)


async def cmd_help(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    lang = _get_lang(context)
    if update.effective_message:
        await update.effective_message.reply_text(t(lang, "help_text"))


async def cmd_cancel(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    lang = _get_lang(context)
    _reset_triage_draft(context)
    if update.effective_message:
        await update.effective_message.reply_text(
            t(lang, "cancelled"),
            reply_markup=ReplyKeyboardRemove(),
        )
    return ConversationHandler.END


# ---------------------------------------------------------------------------
# Step handlers
# ---------------------------------------------------------------------------

async def on_language_selected(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    if not query or not query.data:
        return STATE_LANG
    await query.answer()

    lang = query.data.split(":", 1)[1] if ":" in query.data else DEFAULT_LANGUAGE
    if lang not in ("en", "hi"):
        lang = DEFAULT_LANGUAGE
    context.user_data["lang"] = lang
    await query.edit_message_text(t(lang, "language_saved"))
    _reset_triage_draft(context)
    return await _prompt_location(update, context)


async def on_location_gps(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    msg = update.effective_message
    if not msg or not msg.location:
        return STATE_LOCATION
    lang = _get_lang(context)
    api = _get_api(context)
    lat = float(msg.location.latitude)
    lng = float(msg.location.longitude)

    try:
        resolved = await api.resolve_ward(lat, lng)
        ward_id = str(resolved.get("ward_id") or "").strip()
        if not ward_id:
            return await _apply_region_fallback(update, context, show_notice=True)

        label = (
            str(resolved.get("locality_name") or "").strip()
            or str(resolved.get("display_name") or "").strip()
            or str(resolved.get("ward_name") or "").strip()
            or f"GPS ({lat:.4f}, {lng:.4f})"
        )
        context.user_data["location"] = {
            "ward_id": ward_id,
            "label": label,
            "coords": {"lat": lat, "lng": lng},
            "source": "gps",
        }
        await msg.reply_text(
            t(lang, "location_confirmed", label=label),
            reply_markup=ReplyKeyboardRemove(),
        )
        _reset_triage_draft(context)
        return await _prompt_age(update, context)
    except ApiClientError as exc:
        logger.info("GPS ward resolution failed (%s); trying region-meta fallback.", exc.status_code)
        if exc.is_unreachable:
            await msg.reply_text(_format_api_error(lang, exc))
            return STATE_LOCATION
        return await _apply_region_fallback(update, context, show_notice=True)


async def on_location_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    msg = update.effective_message
    if not msg or not msg.text:
        return STATE_LOCATION
    lang = _get_lang(context)
    text = msg.text.strip()

    # Handle reply-keyboard "Use Region Default Center" button
    if text == t(lang, "btn_region_default"):
        return await _apply_region_fallback(update, context, show_notice=False)

    api = _get_api(context)
    await msg.reply_text(t(lang, "searching_locality"))
    try:
        matches = await api.search_localities(text)
    except ApiClientError as exc:
        await msg.reply_text(_format_api_error(lang, exc))
        return STATE_LOCATION

    if not matches:
        await msg.reply_text(t(lang, "no_locality_match"))
        return STATE_LOCATION

    context.user_data["locality_candidates"] = matches[:8]
    await msg.reply_text(
        t(lang, "pick_locality"),
        reply_markup=locality_results_keyboard(matches[:8]),
    )
    return STATE_LOCATION


async def on_locality_picked(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    if not query or not query.data:
        return STATE_LOCATION
    await query.answer()
    lang = _get_lang(context)

    candidates: list[dict[str, Any]] = context.user_data.get("locality_candidates", [])
    try:
        idx = int(query.data.split(":", 1)[1])
        chosen = candidates[idx]
    except (ValueError, IndexError):
        await query.edit_message_text(t(lang, "session_expired"))
        return STATE_LOCATION

    coords = chosen.get("coords")
    if not coords:
        try:
            meta = await _get_api(context).get_region_meta()
            centroid = meta.get("centroid") or {}
            if "lat" in centroid and "lng" in centroid:
                coords = {"lat": float(centroid["lat"]), "lng": float(centroid["lng"])}
        except (ApiClientError, TypeError, ValueError):
            coords = None

    context.user_data["location"] = {
        "ward_id": chosen["ward_id"],
        "label": chosen["label"],
        "coords": coords,
        "source": "search",
    }
    await query.edit_message_text(t(lang, "location_confirmed", label=chosen["label"]))
    if update.effective_message:
        await update.effective_message.reply_text(
            t(lang, "ask_age"),
            reply_markup=age_keyboard(lang),
        )
    _reset_triage_draft(context)
    return STATE_AGE


async def on_age_selected(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    if not query or not query.data:
        return STATE_AGE
    await query.answer()
    lang = _get_lang(context)
    age = query.data.split(":", 1)[1]
    context.user_data.setdefault("triage", {})["age_group"] = age
    await query.edit_message_text(t(lang, "ask_fever"), reply_markup=fever_keyboard(lang))
    return STATE_FEVER


async def on_fever_selected(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    if not query or not query.data:
        return STATE_FEVER
    await query.answer()
    lang = _get_lang(context)
    fever = query.data.split(":", 1)[1]
    draft = context.user_data.setdefault("triage", {})
    draft["temperature_band"] = fever
    selected: set[str] = set(draft.get("vector_flags", set()))
    await query.edit_message_text(
        t(lang, "ask_vector"),
        reply_markup=vector_keyboard(lang, selected),
    )
    return STATE_VECTOR


async def _handle_toggle_step(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    *,
    draft_key: str,
    current_state: int,
    next_state: int,
    next_prompt_key: str,
    rebuild_current: Any,
    rebuild_next: Any,
) -> int:
    query = update.callback_query
    if not query or not query.data:
        return current_state
    await query.answer()
    lang = _get_lang(context)
    choice = query.data.split(":", 1)[1]
    draft = context.user_data.setdefault("triage", {})
    selected: set[str] = set(draft.get(draft_key, set()))

    if choice == "done":
        next_selected: set[str] = set()
        await query.edit_message_text(
            t(lang, next_prompt_key),
            reply_markup=rebuild_next(lang, next_selected),
        )
        return next_state

    if choice in selected:
        selected.remove(choice)
    else:
        selected.add(choice)
    draft[draft_key] = selected
    await query.edit_message_reply_markup(reply_markup=rebuild_current(lang, selected))
    return current_state


async def on_vector_toggle(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    return await _handle_toggle_step(
        update,
        context,
        draft_key="vector_flags",
        current_state=STATE_VECTOR,
        next_state=STATE_RESP,
        next_prompt_key="ask_resp",
        rebuild_current=vector_keyboard,
        rebuild_next=resp_keyboard,
    )


async def on_resp_toggle(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    return await _handle_toggle_step(
        update,
        context,
        draft_key="resp_flags",
        current_state=STATE_RESP,
        next_state=STATE_GI,
        next_prompt_key="ask_gi",
        rebuild_current=resp_keyboard,
        rebuild_next=gi_keyboard,
    )


async def on_gi_toggle(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    return await _handle_toggle_step(
        update,
        context,
        draft_key="gi_flags",
        current_state=STATE_GI,
        next_state=STATE_RED_FLAGS,
        next_prompt_key="ask_red_flags",
        rebuild_current=gi_keyboard,
        rebuild_next=red_flags_keyboard,
    )


async def on_red_flag_toggle(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    if not query or not query.data:
        return STATE_RED_FLAGS
    await query.answer()
    lang = _get_lang(context)
    choice = query.data.split(":", 1)[1]
    draft = context.user_data.setdefault("triage", {})
    selected: set[str] = set(draft.get("red_flags", set()))

    if choice != "done":
        if choice in selected:
            selected.remove(choice)
        else:
            selected.add(choice)
        draft["red_flags"] = selected
        await query.edit_message_reply_markup(
            reply_markup=red_flags_keyboard(lang, selected)
        )
        return STATE_RED_FLAGS

    # Submit assessment to `POST /api/v1/triage/assess`
    if not context.user_data.get("location", {}).get("ward_id"):
        await query.edit_message_text(t(lang, "location_needed"))
        return await _prompt_location(update, context)

    await query.edit_message_text(t(lang, "submitting"))
    api = _get_api(context)
    payload = _build_triage_payload(context)

    try:
        result = await api.assess_triage(payload)
    except ApiClientError as exc:
        if update.effective_message:
            await update.effective_message.reply_text(_format_api_error(lang, exc))
        return ConversationHandler.END

    context.user_data["last_triage"] = result
    urgency = str(result.get("urgency_tier") or "tele_consult_recommended")
    risk_score = float(result.get("risk_score") or 0.0)
    guidance = str(result.get("patient_guidance") or "")
    recommended_action = str(result.get("recommended_action") or "")
    safety_floor = bool(result.get("safety_floor_triggered", False))
    red_flags_triggered: list[str] = list(result.get("red_flags_triggered") or [])

    if urgency == "urgent_er_routing":
        header = t(lang, "outcome_header_er")
    elif urgency == "self_care_monitor":
        header = t(lang, "outcome_header_self_care")
    else:
        header = t(lang, "outcome_header_tele")

    summary_lines = [
        f"<b>{html.escape(header)}</b>",
        html.escape(t(lang, "score_line", score=round(risk_score))),
    ]
    if safety_floor:
        summary_lines.append(html.escape(t(lang, "safety_floor_note")))
    if guidance:
        summary_lines.append(f"\n{html.escape(guidance)}")
    if recommended_action:
        summary_lines.append(f"\n{html.escape(recommended_action)}")
    summary_lines.append(f"\n<i>{html.escape(t(lang, 'disclaimer'))}</i>")

    msg = update.effective_message
    if msg:
        await msg.reply_text("\n".join(summary_lines), parse_mode="HTML")

    if urgency == "urgent_er_routing":
        need = _infer_default_need(red_flags_triggered, risk_score)
        context.user_data["er_need"] = need
        await _send_hospital_rankings(update, context, need=need)
    else:
        await _send_available_doctors(update, context)

    return ConversationHandler.END


# ---------------------------------------------------------------------------
# Outcome actions (outside the wizard state so buttons stay interactive)
# ---------------------------------------------------------------------------

async def _send_available_doctors(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
) -> None:
    lang = _get_lang(context)
    api = _get_api(context)
    cfg = _get_config(context)
    msg = update.effective_message
    if not msg:
        return

    await msg.reply_text(t(lang, "fetching_doctors"))
    preferred_api_lang = LANGUAGE_API_NAME.get(lang, "English")

    try:
        resp = await api.get_available_doctors(language=preferred_api_lang)
        doctors: list[dict[str, Any]] = list(resp.get("doctors") or [])
        if not doctors:
            # Fallback to any available language across participating hospitals
            resp = await api.get_available_doctors()
            doctors = list(resp.get("doctors") or [])
    except ApiClientError as exc:
        await msg.reply_text(_format_api_error(lang, exc), reply_markup=post_tele_keyboard(lang))
        return

    if not doctors:
        await msg.reply_text(t(lang, "no_doctors"), reply_markup=post_tele_keyboard(lang))
        return

    lines = [f"<b>{html.escape(t(lang, 'doctors_header'))}</b>"]
    for idx, doc in enumerate(doctors[:5], start=1):
        name = html.escape(str(doc.get("name") or doc.get("doctor_id") or "Doctor"))
        specialty = html.escape(str(doc.get("specialty") or ""))
        hospital = html.escape(str(doc.get("hospital_name") or doc.get("hospital_id") or ""))
        langs = html.escape(", ".join(str(x) for x in (doc.get("languages") or [])))
        slot = html.escape(_format_slot_short(doc.get("earliest_slot_start")))
        lines.append(
            f"\n{idx}. <b>{name}</b> — {specialty}\n"
            f"   {hospital} | {langs}\n"
            f"   Earliest: {slot}"
        )

    if cfg.web_app_url:
        lines.append(f"\n{html.escape(t(lang, 'booking_guidance_link', url=cfg.web_app_url))}")
    else:
        lines.append(f"\n{html.escape(t(lang, 'booking_guidance'))}")

    await msg.reply_text(
        "\n".join(lines),
        parse_mode="HTML",
        reply_markup=post_tele_keyboard(lang),
    )


async def _resolve_origin_coords(context: ContextTypes.DEFAULT_TYPE) -> dict[str, float] | None:
    loc = context.user_data.get("location", {})
    coords = loc.get("coords")
    if isinstance(coords, dict) and "lat" in coords and "lng" in coords:
        return {"lat": float(coords["lat"]), "lng": float(coords["lng"])}
    try:
        meta = await _get_api(context).get_region_meta()
        centroid = meta.get("centroid") or {}
        if "lat" in centroid and "lng" in centroid:
            resolved = {"lat": float(centroid["lat"]), "lng": float(centroid["lng"])}
            context.user_data.setdefault("location", {})["coords"] = resolved
            return resolved
    except (ApiClientError, TypeError, ValueError):
        return None
    return None


async def _send_hospital_rankings(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    *,
    need: str,
) -> None:
    lang = _get_lang(context)
    api = _get_api(context)
    msg = update.effective_message
    if not msg:
        return

    coords = await _resolve_origin_coords(context)
    if not coords:
        await msg.reply_text(t(lang, "location_needed"))
        return

    await msg.reply_text(t(lang, "fetching_hospitals"))
    try:
        resp = await api.get_ranked_hospitals(
            lat=coords["lat"],
            lng=coords["lng"],
            need=need,
        )
    except ApiClientError as exc:
        await msg.reply_text(_format_api_error(lang, exc))
        return

    hospitals: list[dict[str, Any]] = list(resp.get("hospitals") or [])
    context.user_data["er_need"] = need
    context.user_data["er_hospitals"] = hospitals[:5]

    need_label = NEED_LABELS.get(lang, NEED_LABELS["en"]).get(need, need.upper())
    if not hospitals:
        await msg.reply_text(
            t(lang, "no_hospitals", need=need_label),
            reply_markup=emergency_actions_keyboard(lang, need, []),
        )
        return

    lines = [f"<b>{html.escape(t(lang, 'hospitals_header', need=need_label))}</b>"]
    if resp.get("osrm_degraded"):
        lines.append(f"<i>{html.escape(t(lang, 'osrm_degraded_note'))}</i>")

    for idx, hosp in enumerate(hospitals[:5], start=1):
        name = html.escape(str(hosp.get("name") or hosp.get("hospital_id") or "Hospital"))
        free = int(hosp.get("available_capacity", 0))
        total = int(hosp.get("total_capacity", 0))
        eta = round(float(hosp.get("eta_minutes", 0)))
        dist = float(hosp.get("distance_km", 0))
        lines.append(
            f"\n#{idx} <b>{name}</b>\n"
            f"   Free: {free}/{total} {html.escape(need_label)} | ETA: ~{eta} min ({dist:.1f} km)"
        )

    await msg.reply_text(
        "\n".join(lines),
        parse_mode="HTML",
        reply_markup=emergency_actions_keyboard(lang, need, hospitals[:5]),
    )


async def on_need_switch(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    query = update.callback_query
    if not query or not query.data:
        return
    await query.answer()
    need = query.data.split(":", 1)[1]
    if need not in ("icu", "general", "oxygen"):
        return
    await _send_hospital_rankings(update, context, need=need)


async def on_hold_bed(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    query = update.callback_query
    if not query or not query.data:
        return
    await query.answer()
    lang = _get_lang(context)
    msg = update.effective_message

    hospitals: list[dict[str, Any]] = context.user_data.get("er_hospitals", [])
    need = str(context.user_data.get("er_need") or "general")
    try:
        idx = int(query.data.split(":", 1)[1])
        target = hospitals[idx]
    except (ValueError, IndexError):
        if msg:
            await msg.reply_text(t(lang, "session_expired"))
        return

    api = _get_api(context)
    triage_session_id = context.user_data.get("last_triage", {}).get("triage_session_id")
    user_id = str(update.effective_user.id) if update.effective_user else None

    try:
        reservation = await api.reserve_bed(
            hospital_id=str(target["hospital_id"]),
            need=need,
            triage_session_id=str(triage_session_id) if triage_session_id else None,
            patient_ref=f"tg_{user_id}" if user_id else None,
            hold_minutes=15,
        )
    except ApiClientError as exc:
        if exc.is_conflict:
            if msg:
                await msg.reply_text(t(lang, "hold_conflict"))
            await _send_hospital_rankings(update, context, need=need)
            return
        if msg:
            await msg.reply_text(_format_api_error(lang, exc))
        return

    need_label = NEED_LABELS.get(lang, NEED_LABELS["en"]).get(need, need.upper())
    if msg:
        await msg.reply_text(
            t(
                lang,
                "hold_success",
                hospital=str(target.get("name") or target["hospital_id"]),
                need=need_label,
                reservation_id=str(reservation.get("reservation_id") or ""),
                expires_at=_format_slot_short(str(reservation.get("expires_at") or "")),
                remaining=int(reservation.get("remaining_available", 0)),
            ),
            reply_markup=post_tele_keyboard(lang),
        )


def build_conversation_handler() -> ConversationHandler:
    """Build the complete async ConversationHandler for `/bot/main.py`."""
    return ConversationHandler(
        entry_points=[
            CommandHandler("start", cmd_start),
            CommandHandler("check", cmd_check),
            CommandHandler("language", cmd_language),
            CallbackQueryHandler(cmd_check, pattern="^act:new_check$"),
            CallbackQueryHandler(cmd_start, pattern="^act:lang$"),
        ],
        states={
            STATE_LANG: [
                CallbackQueryHandler(on_language_selected, pattern="^lang:(en|hi)$"),
            ],
            STATE_LOCATION: [
                MessageHandler(filters.LOCATION, on_location_gps),
                MessageHandler(filters.TEXT & ~filters.COMMAND, on_location_text),
                CallbackQueryHandler(on_locality_picked, pattern=r"^loc_pick:\d+$"),
            ],
            STATE_AGE: [
                CallbackQueryHandler(on_age_selected, pattern="^age:[a-z_]+$"),
            ],
            STATE_FEVER: [
                CallbackQueryHandler(on_fever_selected, pattern="^fever:[a-z_]+$"),
            ],
            STATE_VECTOR: [
                CallbackQueryHandler(on_vector_toggle, pattern="^vec:[a-z_]+$"),
            ],
            STATE_RESP: [
                CallbackQueryHandler(on_resp_toggle, pattern="^resp:[a-z_]+$"),
            ],
            STATE_GI: [
                CallbackQueryHandler(on_gi_toggle, pattern="^gi:[a-z_]+$"),
            ],
            STATE_RED_FLAGS: [
                CallbackQueryHandler(on_red_flag_toggle, pattern="^rf:[a-z0-9_]+$"),
            ],
        },
        fallbacks=[
            CommandHandler("cancel", cmd_cancel),
            CommandHandler("help", cmd_help),
            CommandHandler("start", cmd_start),
            CommandHandler("check", cmd_check),
            CommandHandler("language", cmd_language),
        ],
        allow_reentry=True,
        per_message=False,
    )
