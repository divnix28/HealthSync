"""Environment-driven configuration for the HealthSync Telegram bot.

Zero secrets, city names, ward prefixes, or coordinates are hardcoded here.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    # python-dotenv is optional if env vars are exported by the host shell
    pass


@dataclass(frozen=True)
class BotConfig:
    """Validated runtime configuration read strictly from environment variables."""

    telegram_bot_token: str
    api_base_url: str
    web_app_url: str | None
    request_timeout_seconds: float
    log_level: str

    @classmethod
    def from_env(cls) -> "BotConfig":
        token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
        if not token:
            raise ValueError(
                "TELEGRAM_BOT_TOKEN is required. Copy bot/.env.example to bot/.env "
                "and supply a valid BotFather token (never commit secrets)."
            )

        api_base = os.getenv("API_BASE_URL", "http://localhost:8000").strip().rstrip("/")
        if not api_base.startswith(("http://", "https://")):
            raise ValueError(
                "API_BASE_URL must start with http:// or https:// "
                f"(received: {api_base!r})."
            )

        raw_web_url = os.getenv("WEB_APP_URL", "").strip().rstrip("/")
        web_app_url = raw_web_url if raw_web_url.startswith(("http://", "https://")) else None

        raw_timeout = os.getenv("API_TIMEOUT_SECONDS", "12").strip()
        try:
            timeout_sec = max(2.0, min(60.0, float(raw_timeout)))
        except ValueError:
            timeout_sec = 12.0

        log_level = os.getenv("LOG_LEVEL", "INFO").strip().upper() or "INFO"

        return cls(
            telegram_bot_token=token,
            api_base_url=api_base,
            web_app_url=web_app_url,
            request_timeout_seconds=timeout_sec,
            log_level=log_level,
        )
