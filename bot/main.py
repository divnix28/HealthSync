"""Entrypoint for the HealthSync Multilingual (EN/HI) Telegram Bot.

Run from the repository root:
    python -m bot.main
"""

from __future__ import annotations

import logging

from telegram import Update
from telegram.ext import Application, CallbackQueryHandler, CommandHandler, ContextTypes

from .api_client import HealthSyncApiClient
from .config import BotConfig
from .handlers import (
    build_conversation_handler,
    cmd_help,
    on_hold_bed,
    on_need_switch,
)

logger = logging.getLogger(__name__)


async def on_global_error(update: object, context: ContextTypes.DEFAULT_TYPE) -> None:
    logger.exception("Unhandled exception while handling Telegram update: %s", context.error)
    if isinstance(update, Update) and update.effective_message:
        try:
            await update.effective_message.reply_text(
                "Sorry, an unexpected error occurred. Please try /check again."
            )
        except Exception:
            pass


async def _post_shutdown(application: Application) -> None:
    api_client: HealthSyncApiClient | None = application.bot_data.get("api_client")
    if api_client is not None:
        await api_client.close()


def create_application(config: BotConfig) -> Application:
    api_client = HealthSyncApiClient(
        base_url=config.api_base_url,
        timeout_seconds=config.request_timeout_seconds,
    )

    app = (
        Application.builder()
        .token(config.telegram_bot_token)
        .post_shutdown(_post_shutdown)
        .build()
    )
    app.bot_data["config"] = config
    app.bot_data["api_client"] = api_client

    app.add_handler(build_conversation_handler())
    app.add_handler(CallbackQueryHandler(on_need_switch, pattern="^need:(icu|general|oxygen)$"))
    app.add_handler(CallbackQueryHandler(on_hold_bed, pattern=r"^hold:\d+$"))
    app.add_handler(CommandHandler("help", cmd_help))
    app.add_error_handler(on_global_error)
    return app


def main() -> None:
    config = BotConfig.from_env()
    logging.basicConfig(
        level=getattr(logging, config.log_level, logging.INFO),
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )
    logger.info("Starting HealthSync Telegram Bot (API base: %s)", config.api_base_url)
    app = create_application(config)
    app.run_polling(allowed_updates=Update.ALL_TYPES)


if __name__ == "__main__":
    main()
