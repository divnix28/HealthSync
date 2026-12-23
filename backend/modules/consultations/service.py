"""Jitsi room generation and consultation consent window helpers."""

from __future__ import annotations

import os
import re
import secrets
from datetime import datetime, timedelta, timezone

DEFAULT_JITSI_BASE_URL = os.getenv("JITSI_BASE_URL", "https://meet.jit.si").rstrip("/")
DEFAULT_CONSENT_GRACE_MINUTES = int(os.getenv("CONSULTATION_CONSENT_GRACE_MINUTES", "30"))
_SAFE_PREFIX_RE = re.compile(r"[^A-Za-z0-9]")


def generate_jitsi_room_url(prefix: str = "hs") -> str:
    """Generate a unique unguessable Jitsi Meet room URL."""
    clean_prefix = _SAFE_PREFIX_RE.sub("", prefix)[:12] or "hs"
    token = secrets.token_urlsafe(18).replace("-", "").replace("_", "")
    return f"{DEFAULT_JITSI_BASE_URL}/{clean_prefix}-{token}"


def compute_consent_expiry(
    slot_end: datetime,
    *,
    grace_minutes: int = DEFAULT_CONSENT_GRACE_MINUTES,
) -> datetime:
    """Scope temporary PHI consent strictly to the consultation window (+ bounded grace period)."""
    end_dt = slot_end
    if end_dt.tzinfo is None:
        end_dt = end_dt.replace(tzinfo=timezone.utc)
    return end_dt + timedelta(minutes=max(5, int(grace_minutes)))
