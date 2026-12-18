"""Retry committed TLS intents; a job tick never performs transport or CA I/O."""

from datetime import UTC, datetime

from sqlalchemy.exc import SQLAlchemyError

from app.db import GetDB
from app.db.base import begin_immediate_if_sqlite
from app.observability.adapters.logging import get_logger
from app.xray_tls_refresh.adapters import certificate_refresh, due_nodes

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
