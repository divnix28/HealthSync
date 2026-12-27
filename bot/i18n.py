"""City-neutral English (en) and Hindi (hi) copy catalog for the Telegram bot.

All triage text is strictly non-diagnostic and avoids naming any specific city,
ward ID prefix, locality, or hospital.
"""

from __future__ import annotations

from typing import Any

SUPPORTED_LANGUAGES: tuple[str, ...] = ("en", "hi")
DEFAULT_LANGUAGE = "en"

LANGUAGE_LABELS: dict[str, str] = {
    "en": "English",
    "hi": "हिंदी (Hindi)",
}

# Maps bot language code to backend `/doctors/available?language=...` filter value
LANGUAGE_API_NAME: dict[str, str] = {
    "en": "English",
    "hi": "Hindi",
}

MESSAGES: dict[str, dict[str, str]] = {
    "en": {
        "choose_language": (
            "Welcome! Please choose your preferred language.\n"
            "स्वागत है! कृपया अपनी भाषा चुनें।"
        ),
        "language_saved": "Language set to English.",
        "disclaimer": (
            "Important Notice (Non-Diagnostic): This assistant only helps route you "
            "to the right level of care for fever/vector-borne, breathing, or "
            "stomach/hydration symptoms. It does NOT provide a medical diagnosis. "
            "A qualified human doctor makes all clinical decisions. If symptoms "
            "worsen at any time, seek emergency care immediately."
        ),
        "ask_location": (
            "Share location or type your locality/neighbourhood.\n\n"
            "Tap the button below to share your live GPS pin, or simply type your "
            "colony/neighbourhood name."
        ),
        "btn_share_gps": "Share My Live Location",
        "btn_region_default": "Use Region Default Center",
        "searching_locality": "Searching matching localities…",
        "no_locality_match": (
            "No matching locality was found. Please try another spelling or tap "
            "\"Share My Live Location\"."
        ),
        "pick_locality": "Select your closest locality/neighbourhood:",
        "location_confirmed": "Location set: {label}",
        "location_fallback_notice": (
            "Could not match those GPS coordinates directly, so we centered on "
            "{region_name}'s default area. Type your locality/neighbourhood anytime "
            "via /check to refine."
        ),
        "location_needed": (
            "Please share your location or type your locality/neighbourhood first."
        ),
        "ask_age": "Step 1/6 — Select the patient's age group:",
        "ask_fever": "Step 2/6 — How high is the fever right now?",
        "ask_vector": (
            "Step 3/6 — Body ache, eye pain & rash (vector-borne domain).\n"
            "Tap all that apply, then tap Continue:"
        ),
        "ask_resp": (
            "Step 4/6 — Cough, throat & breathing (respiratory domain).\n"
            "Tap all that apply, then tap Continue:"
        ),
        "ask_gi": (
            "Step 5/6 — Stomach & hydration (waterborne domain).\n"
            "Tap all that apply, then tap Continue:"
        ),
        "ask_red_flags": (
            "Step 6/6 — Are ANY of these urgent warning signs present right now?\n"
            "Tap all that apply, then tap Submit Check:"
        ),
        "btn_continue": "Continue →",
        "btn_submit": "Submit Symptom Check",
        "btn_none_continue": "None of these →",
        "submitting": "Checking urgency guidance safely…",
        "outcome_header_self_care": "Care Guidance: Self-Care & Monitor",
        "outcome_header_tele": "Care Guidance: Tele-Consultation Recommended",
        "outcome_header_er": "URGENT: Emergency Hospital Care Recommended",
        "safety_floor_note": "Safety-floor escalation triggered by warning signs.",
        "score_line": "Urgency index: {score}/100",
        "fetching_doctors": "Finding available doctors across partner hospitals…",
        "doctors_header": "Available Doctors (earliest open slots):",
        "no_doctors": (
            "No open doctor slots were returned right now. Please try again shortly "
            "or check the patient web portal."
        ),
        "booking_guidance": (
            "To complete 1-click booking with a Jitsi video room and temporary "
            "consent token, use the Patient Care portal"
        ),
        "booking_guidance_link": (
            "To complete 1-click booking with a Jitsi video room and temporary "
            "consent token, open: {url}"
        ),
        "fetching_hospitals": "Ranking nearest emergency hospitals with open capacity…",
        "hospitals_header": (
            "Nearest Ranked Hospitals ({need}) — live driving ETA & confirmed free beds:"
        ),
        "no_hospitals": (
            "No hospitals currently report free {need} capacity. Try switching the "
            "capacity type below or refresh."
        ),
        "osrm_degraded_note": (
            "Note: Live road-time routing is temporarily degraded; showing estimated fallback ETAs."
        ),
        "btn_need_icu": "ICU Bed",
        "btn_need_general": "General Bed",
        "btn_need_oxygen": "Oxygen",
        "btn_hold_bed": "Hold Bed (15m): #{rank}",
        "btn_new_check": "Start New Check",
        "btn_change_lang": "Change Language",
        "hold_success": (
            "Emergency Bed Hold Confirmed (15 minutes)!\n"
            "Hospital: {hospital}\n"
            "Resource: {need}\n"
            "Hold Ref: {reservation_id}\n"
            "Expires: {expires_at}\n"
            "Remaining free after hold: {remaining}\n\n"
            "Please show this reference upon arrival."
        ),
        "hold_conflict": (
            "That bed was just taken by another patient (HTTP 409 Conflict). "
            "We refreshed live hospital availability below so you can hold the next nearest bed."
        ),
        "cancelled": "Session cancelled. Send /check anytime to begin a new symptom check.",
        "help_text": (
            "Available commands:\n"
            "/start — Choose language & begin\n"
            "/check — Run a guided symptom check\n"
            "/language — Switch English / हिंदी\n"
            "/cancel — Cancel the current step\n"
            "/help — Show this message"
        ),
        "error_unreachable": (
            "Could not reach the HealthSync backend right now. Please check your "
            "connection or try again in a moment."
        ),
        "error_validation": (
            "The request could not be processed (HTTP {status}): {detail}"
        ),
        "error_generic": "Something went wrong. Please try /check again shortly.",
        "session_expired": (
            "Your previous check session has reset. Send /check to start a fresh assessment."
        ),
    },
    "hi": {
        "choose_language": (
            "स्वागत है! कृपया अपनी पसंदीदा भाषा चुनें।\n"
            "Welcome! Please choose your preferred language."
        ),
        "language_saved": "भाषा हिंदी (Hindi) सेट हो गई है।",
        "disclaimer": (
            "महत्वपूर्ण सूचना (गैर-निदानात्मक): यह सहायक केवल बुखार/मच्छर-जनित, "
            "सांस संबंधी, या पेट/निर्जलीकरण लक्षणों के आधार पर सही देखभाल स्तर तक "
            "मार्गदर्शन करता है। यह कोई चिकित्सकीय निदान (diagnosis) नहीं देता। "
            "सभी चिकित्सकीय निर्णय योग्य मानव डॉक्टर द्वारा लिए जाते हैं। लक्षण बढ़ने पर "
            "तुरंत आपातकालीन देखभाल लें।"
        ),
        "ask_location": (
            "अपनी लोकेशन शेयर करें या अपना इलाका / मोहल्ला टाइप करें।\n"
            "(Share location or type your locality/neighbourhood)\n\n"
            "नीचे बटन दबाकर लाइव GPS लोकेशन भेजें, या अपने क्षेत्र का नाम लिखें।"
        ),
        "btn_share_gps": "मेरी लाइव लोकेशन शेयर करें",
        "btn_region_default": "क्षेत्र का डिफ़ॉल्ट केंद्र चुनें",
        "searching_locality": "मिलते-जुलते इलाके खोजे जा रहे हैं…",
        "no_locality_match": (
            "कोई मिलता-जुलता इलाका नहीं मिला। कृपया अलग स्पेलिंग लिखें या "
            "\"मेरी लाइव लोकेशन शेयर करें\" बटन दबाएं।"
        ),
        "pick_locality": "अपना सबसे नज़दीकी इलाका / मोहल्ला चुनें:",
        "location_confirmed": "लोकेशन सेट हो गई: {label}",
        "location_fallback_notice": (
            "इन GPS निर्देशांकों का सीधा मिलान नहीं हुआ, इसलिए {region_name} के "
            "डिफ़ॉल्ट केंद्र का उपयोग किया गया है। सटीक इलाके के लिए /check से "
            "अपना मोहल्ला टाइप करें।"
        ),
        "location_needed": (
            "कृपया पहले अपनी लोकेशन शेयर करें या अपना इलाका / मोहल्ला टाइप करें।"
        ),
        "ask_age": "चरण 1/6 — मरीज़ का आयु वर्ग चुनें:",
        "ask_fever": "चरण 2/6 — अभी बुखार कितना तेज़ लग रहा है?",
        "ask_vector": (
            "चरण 3/6 — शरीर दर्द, आंखों के पीछे दर्द व चकत्ते (डेंगू/वेक्टर क्षेत्र)।\n"
            "जो लागू हो उसे चुनें, फिर 'आगे बढ़ें' दबाएं:"
        ),
        "ask_resp": (
            "चरण 4/6 — खांसी, गला व सांस (श्वसन क्षेत्र)।\n"
            "जो लागू हो उसे चुनें, फिर 'आगे बढ़ें' दबाएं:"
        ),
        "ask_gi": (
            "चरण 5/6 — पेट व पानी की कमी (जल-जनित क्षेत्र)।\n"
            "जो लागू हो उसे चुनें, फिर 'आगे बढ़ें' दबाएं:"
        ),
        "ask_red_flags": (
            "चरण 6/6 — क्या इनमें से कोई भी गंभीर चेतावनी संकेत अभी मौजूद है?\n"
            "जो लागू हो उसे चुनें, फिर 'जांच सबमिट करें' दबाएं:"
        ),
        "btn_continue": "आगे बढ़ें →",
        "btn_submit": "जांच सबमिट करें",
        "btn_none_continue": "इनमें से कोई नहीं →",
        "submitting": "सुरक्षित मार्गदर्शन तैयार किया जा रहा है…",
        "outcome_header_self_care": "मार्गदर्शन: घर पर देखभाल और निगरानी",
        "outcome_header_tele": "मार्गदर्शन: डॉक्टर से टेली-कंसल्ट की सलाह",
        "outcome_header_er": "अत्यावश्यक: तुरंत आपातकालीन अस्पताल जाएं",
        "safety_floor_note": "चेतावनी संकेतों के कारण सुरक्षा-स्तर पर तुरंत आपातकालीन सलाह दी गई है।",
        "score_line": "आपातता सूचकांक: {score}/100",
        "fetching_doctors": "साझेदार अस्पतालों में उपलब्ध डॉक्टर खोजे जा रहे हैं…",
        "doctors_header": "उपलब्ध डॉक्टर (सबसे पहला स्लॉट):",
        "no_doctors": (
            "अभी कोई खाली डॉक्टर स्लॉट नहीं मिला। कृपया थोड़ी देर में फिर प्रयास करें "
            "या वेब पोर्टल देखें।"
        ),
        "booking_guidance": (
            "Jitsi वीडियो रूम और अस्थायी सहमति टोकन के साथ 1-क्लिक बुकिंग के लिए "
            "पेशेंट केयर वेब पोर्टल का उपयोग करें।"
        ),
        "booking_guidance_link": (
            "Jitsi वीडियो रूम और अस्थायी सहमति टोकन के साथ 1-क्लिक बुकिंग के लिए खोलें: {url}"
        ),
        "fetching_hospitals": "खाली बेड वाले सबसे नज़दीकी आपातकालीन अस्पताल खोजे जा रहे हैं…",
        "hospitals_header": (
            "सबसे नज़दीकी अस्पताल ({need}) — ड्राइविंग ETA और पुष्टि किए गए खाली बेड:"
        ),
        "no_hospitals": (
            "अभी किसी भी अस्पताल में खाली {need} उपलब्ध नहीं दिख रहा है। नीचे बेड प्रकार "
            "बदलें या रीफ़्रेश करें।"
        ),
        "osrm_degraded_note": (
            "सूचना: लाइव सड़क-समय सेवा अभी धीमी है; अनुमानित ETA दिखाया जा रहा है।"
        ),
        "btn_need_icu": "ICU बेड",
        "btn_need_general": "जनरल बेड",
        "btn_need_oxygen": "ऑक्सीजन",
        "btn_hold_bed": "बेड होल्ड (15 मि.): #{rank}",
        "btn_new_check": "नई जांच शुरू करें",
        "btn_change_lang": "भाषा बदलें",
        "hold_success": (
            "आपातकालीन बेड होल्ड की पुष्टि हो गई (15 मिनट)!\n"
            "अस्पताल: {hospital}\n"
            "संसाधन: {need}\n"
            "होल्ड संदर्भ: {reservation_id}\n"
            "समाप्ति समय: {expires_at}\n"
            "होल्ड के बाद शेष खाली: {remaining}\n\n"
            "कृपया अस्पताल पहुँचने पर यह संदर्भ संख्या दिखाएं।"
        ),
        "hold_conflict": (
            "वह बेड अभी किसी अन्य मरीज़ ने बुक कर लिया (HTTP 409 Conflict)। "
            "हमने लाइव उपलब्धता रीफ़्रेश कर दी है ताकि आप अगला नज़दीकी बेड होल्ड कर सकें।"
        ),
        "cancelled": "प्रक्रिया रद्द कर दी गई। नई जांच के लिए कभी भी /check भेजें।",
        "help_text": (
            "उपलब्ध कमांड:\n"
            "/start — भाषा चुनें और शुरू करें\n"
            "/check — निर्देशित लक्षण जांच शुरू करें\n"
            "/language — English / हिंदी बदलें\n"
            "/cancel — वर्तमान चरण रद्द करें\n"
            "/help — सहायता संदेश देखें"
        ),
        "error_unreachable": (
            "अभी HealthSync सर्वर से संपर्क नहीं हो पा रहा है। कृपया थोड़ी देर बाद फिर प्रयास करें।"
        ),
        "error_validation": (
            "अनुरोध संसाधित नहीं हो सका (HTTP {status}): {detail}"
        ),
        "error_generic": "कुछ त्रुटि हुई। कृपया थोड़ी देर में /check दोबारा चलाएं।",
        "session_expired": (
            "आपकी पिछली जांच रीसेट हो गई है। नई जांच के लिए /check भेजें।"
        ),
    },
}

AGE_LABELS: dict[str, dict[str, str]] = {
    "en": {
        "infant": "Infant (< 2 yrs)",
        "child": "Child (2–17 yrs)",
        "adult": "Adult (18–59 yrs)",
        "older_adult": "Older adult (60+ yrs)",
    },
    "hi": {
        "infant": "शिशु (2 वर्ष से कम)",
        "child": "बच्चा (2–17 वर्ष)",
        "adult": "वयस्क (18–59 वर्ष)",
        "older_adult": "वरिष्ठ नागरिक (60+ वर्ष)",
    },
}

FEVER_LABELS: dict[str, dict[str, str]] = {
    "en": {
        "none": "No fever",
        "low_grade": "Low-grade fever",
        "moderate": "Moderate fever",
        "high": "High fever",
        "very_high": "Very high fever",
    },
    "hi": {
        "none": "बुखार नहीं",
        "low_grade": "हल्का बुखार",
        "moderate": "मध्यम बुखार",
        "high": "तेज़ बुखार",
        "very_high": "बहुत तेज़ बुखार",
    },
}

# Target domain symptoms strictly mapped to Member 4 backend schema fields
VECTOR_OPTIONS: list[tuple[str, str, str]] = [
    ("body_ache", "Body or joint pain", "शरीर या जोड़ों में दर्द"),
    ("retro_orbital_pain", "Pain behind the eyes", "आंखों के पीछे दर्द"),
    ("skin_rash", "New skin rash", "त्वचा पर नए चकत्ते"),
    ("chills", "Chills / shivering", "ठंड लगना / कंपकंपी"),
]

RESP_OPTIONS: list[tuple[str, str, str]] = [
    ("cough", "Cough", "खांसी"),
    ("shortness_of_breath", "Shortness of breath", "सांस फूलना"),
    ("wheezing", "Wheezing sound", "सांस में सीटी जैसी आवाज़"),
    ("sore_throat", "Sore throat", "गले में खराश"),
    ("chest_tightness", "Chest tightness", "सीने में जकड़न"),
]

GI_OPTIONS: list[tuple[str, str, str]] = [
    ("diarrhea", "Frequent loose stools", "बार-बार दस्त"),
    ("vomiting", "Vomiting", "उल्टी"),
    ("abdominal_pain", "Stomach pain / cramps", "पेट दर्द / मरोड़"),
    ("unable_to_keep_fluids", "Cannot keep fluids down", "तरल पदार्थ नहीं रुक रहे"),
    ("dark_or_minimal_urine", "Dark / very little urine", "गहरा या बहुत कम पेशाब"),
    ("dizziness_on_standing", "Dizzy when standing", "खड़े होने पर चक्कर"),
]

RED_FLAG_OPTIONS: list[tuple[str, str, str]] = [
    ("severe_breathing_distress", "Severe trouble breathing", "सांस लेने में गंभीर तकलीफ"),
    ("oxygen_saturation_below_92", "Low oxygen (SpO2 < 92%)", "ऑक्सीजन कम (SpO2 < 92%)"),
    ("chest_pain_or_pressure", "Chest pain or pressure", "सीने में दर्द या दबाव"),
    ("persistent_high_fever_with_bleeding", "High fever with bleeding", "तेज़ बुखार के साथ रक्तस्राव"),
    ("bleeding_gums_or_nose", "Bleeding gums or nose", "मसूड़ों या नाक से खून"),
    ("severe_dehydration", "Severe dehydration", "गंभीर पानी की कमी"),
    ("confusion_or_altered_mental_status", "Confusion / extreme drowsiness", "भ्रम या अत्यधिक बेहोशी/नींद"),
    ("unresponsive_or_seizure", "Unresponsive or seizure", "बेहोश होना या दौरे पड़ना"),
]

NEED_LABELS: dict[str, dict[str, str]] = {
    "en": {"icu": "ICU Bed", "general": "General Bed", "oxygen": "Oxygen Support"},
    "hi": {"icu": "ICU बेड", "general": "जनरल बेड", "oxygen": "ऑक्सीजन सहायता"},
}


def t(lang: str, key: str, **kwargs: Any) -> str:
    """Lookup localized copy safely with English fallback."""
    code = lang if lang in MESSAGES else DEFAULT_LANGUAGE
    template = MESSAGES[code].get(key) or MESSAGES[DEFAULT_LANGUAGE].get(key, key)
    if kwargs:
        try:
            return template.format(**kwargs)
        except Exception:
            return template
    return template


def option_label(lang: str, en_text: str, hi_text: str) -> str:
    return hi_text if lang == "hi" else en_text
