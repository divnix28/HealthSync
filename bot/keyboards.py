"""Inline and reply keyboard builders for the multilingual Telegram bot.

All callback payloads stay compact (< 64 bytes) by referencing session indices
for dynamic IDs (`ward_id`, `hospital_id`).
"""

from __future__ import annotations

from typing import Any

from telegram import (
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    KeyboardButton,
    ReplyKeyboardMarkup,
)

from .i18n import (
    AGE_LABELS,
    FEVER_LABELS,
    GI_OPTIONS,
    LANGUAGE_LABELS,
    RED_FLAG_OPTIONS,
    RESP_OPTIONS,
    VECTOR_OPTIONS,
    option_label,
    t,
)


def language_keyboard() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        [
            [
                InlineKeyboardButton(LANGUAGE_LABELS["en"], callback_data="lang:en"),
                InlineKeyboardButton(LANGUAGE_LABELS["hi"], callback_data="lang:hi"),
            ]
        ]
    )


def location_reply_keyboard(lang: str) -> ReplyKeyboardMarkup:
    return ReplyKeyboardMarkup(
        [
            [KeyboardButton(text=t(lang, "btn_share_gps"), request_location=True)],
            [KeyboardButton(text=t(lang, "btn_region_default"))],
        ],
        resize_keyboard=True,
        one_time_keyboard=True,
    )


def locality_results_keyboard(matches: list[dict[str, Any]]) -> InlineKeyboardMarkup:
    rows: list[list[InlineKeyboardButton]] = []
    for idx, item in enumerate(matches[:8]):
        label = item["label"]
        ward_name = item.get("ward_name")
        btn_text = f"{label} ({ward_name})" if ward_name and ward_name != label else label
        rows.append(
            [InlineKeyboardButton(btn_text[:60], callback_data=f"loc_pick:{idx}")]
        )
    return InlineKeyboardMarkup(rows)


def age_keyboard(lang: str) -> InlineKeyboardMarkup:
    labels = AGE_LABELS.get(lang, AGE_LABELS["en"])
    return InlineKeyboardMarkup(
        [
            [
                InlineKeyboardButton(labels["infant"], callback_data="age:infant"),
                InlineKeyboardButton(labels["child"], callback_data="age:child"),
            ],
            [
                InlineKeyboardButton(labels["adult"], callback_data="age:adult"),
                InlineKeyboardButton(labels["older_adult"], callback_data="age:older_adult"),
            ],
        ]
    )


def fever_keyboard(lang: str) -> InlineKeyboardMarkup:
    labels = FEVER_LABELS.get(lang, FEVER_LABELS["en"])
    return InlineKeyboardMarkup(
        [
            [
                InlineKeyboardButton(labels["none"], callback_data="fever:none"),
                InlineKeyboardButton(labels["low_grade"], callback_data="fever:low_grade"),
            ],
            [
                InlineKeyboardButton(labels["moderate"], callback_data="fever:moderate"),
                InlineKeyboardButton(labels["high"], callback_data="fever:high"),
            ],
            [
                InlineKeyboardButton(labels["very_high"], callback_data="fever:very_high"),
            ],
        ]
    )


def _multiselect_keyboard(
    lang: str,
    prefix: str,
    options: list[tuple[str, str, str]],
    selected: set[str],
    done_key: str,
) -> InlineKeyboardMarkup:
    rows: list[list[InlineKeyboardButton]] = []
    for key, en_text, hi_text in options:
        marker = "✅ " if key in selected else "▫️ "
        rows.append(
            [
                InlineKeyboardButton(
                    f"{marker}{option_label(lang, en_text, hi_text)}",
                    callback_data=f"{prefix}:{key}",
                )
            ]
        )
    action_label = t(lang, done_key) if selected else (
        t(lang, "btn_none_continue") if done_key == "btn_continue" else t(lang, done_key)
    )
    rows.append([InlineKeyboardButton(action_label, callback_data=f"{prefix}:done")])
    return InlineKeyboardMarkup(rows)


def vector_keyboard(lang: str, selected: set[str]) -> InlineKeyboardMarkup:
    return _multiselect_keyboard(lang, "vec", VECTOR_OPTIONS, selected, "btn_continue")


def resp_keyboard(lang: str, selected: set[str]) -> InlineKeyboardMarkup:
    return _multiselect_keyboard(lang, "resp", RESP_OPTIONS, selected, "btn_continue")


def gi_keyboard(lang: str, selected: set[str]) -> InlineKeyboardMarkup:
    return _multiselect_keyboard(lang, "gi", GI_OPTIONS, selected, "btn_continue")


def red_flags_keyboard(lang: str, selected: set[str]) -> InlineKeyboardMarkup:
    return _multiselect_keyboard(lang, "rf", RED_FLAG_OPTIONS, selected, "btn_submit")


def post_tele_keyboard(lang: str) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        [
            [
                InlineKeyboardButton(t(lang, "btn_new_check"), callback_data="act:new_check"),
                InlineKeyboardButton(t(lang, "btn_change_lang"), callback_data="act:lang"),
            ]
        ]
    )


def emergency_actions_keyboard(
    lang: str,
    active_need: str,
    hospitals: list[dict[str, Any]],
) -> InlineKeyboardMarkup:
    def _need_btn(code: str, label_key: str) -> InlineKeyboardButton:
        prefix = "• " if code == active_need else ""
        return InlineKeyboardButton(
            f"{prefix}{t(lang, label_key)}",
            callback_data=f"need:{code}",
        )

    rows: list[list[InlineKeyboardButton]] = [
        [
            _need_btn("icu", "btn_need_icu"),
            _need_btn("general", "btn_need_general"),
            _need_btn("oxygen", "btn_need_oxygen"),
        ]
    ]

    for idx, hospital in enumerate(hospitals[:3]):
        if int(hospital.get("available_capacity", 0)) > 0:
            rows.append(
                [
                    InlineKeyboardButton(
                        t(lang, "btn_hold_bed", rank=idx + 1),
                        callback_data=f"hold:{idx}",
                    )
                ]
            )

    rows.append(
        [
            InlineKeyboardButton(t(lang, "btn_new_check"), callback_data="act:new_check"),
            InlineKeyboardButton(t(lang, "btn_change_lang"), callback_data="act:lang"),
        ]
    )
    return InlineKeyboardMarkup(rows)
