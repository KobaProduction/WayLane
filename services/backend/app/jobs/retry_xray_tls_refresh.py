"""Retry committed TLS intents; a job tick never performs transport or CA I/O."""

from datetime import UTC, datetime

from sqlalchemy.exc import SQLAlchemyError

from app import scheduler
from app.db import GetDB
from app.db.base import begin_immediate_if_sqlite
from app.observability.adapters.logging import get_logger
from app.xray_tls_refresh.adapters import certificate_refresh, due_nodes
from config import runtime_settings

logger = get_logger("xray-tls-refresh")


async def retry_xray_tls_refresh() -> None:
    now = datetime.now(UTC)
    async with GetDB() as db:
        nodes = await due_nodes(db, now)
    for node in nodes:
        try:
            async with GetDB() as db:
                await begin_immediate_if_sqlite(db)
                await certificate_refresh(db).retry(node, now)
                await db.commit()
        except SQLAlchemyError as exc:
            # Nothing was acknowledged; the committed intent remains retryable.
            logger.warning("Xray TLS delivery deferred: %s", type(exc).__name__)


if runtime_settings.role.runs_scheduler:
    scheduler.add_job(
        retry_xray_tls_refresh, "interval", seconds=5, max_instances=1,
        coalesce=True, misfire_grace_time=60, id="retry_xray_tls_refresh", replace_existing=True,
    )
