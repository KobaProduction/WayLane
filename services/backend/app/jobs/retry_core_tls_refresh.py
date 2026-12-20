"""Retry committed TLS intents; a job tick never performs transport or CA I/O."""

from datetime import UTC, datetime

from sqlalchemy.exc import SQLAlchemyError

from app.blazecore_apply.domain import ApplyConflict
from app.db import GetDB
from app.db.base import begin_immediate_if_sqlite
from app.observability.adapters.logging import get_logger
from app.tls_material.adapters.refresh import certificate_refresh
from app.xray_tls_refresh.adapters import due_nodes

logger = get_logger("core-tls-refresh")


async def retry_core_tls_refresh() -> None:
    now = datetime.now(UTC)
    await _retry_blaze(now)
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


async def _retry_blaze(now):
    from app.core_configs_catalog.adapters.tls_refresh import defer_profile, due_profiles, refresh_profile

    async with GetDB() as db:
        targets = await due_profiles(db, now)
    for node, generation in targets:
        try:
            async with GetDB() as db:
                await refresh_profile(db, now, node, generation)
                await db.commit()
        except (SQLAlchemyError, ApplyConflict, ValueError, KeyError) as exc:
            logger.warning("BlazeCore TLS delivery deferred: %s", type(exc).__name__)
            async with GetDB() as db:
                await defer_profile(db, now, node, generation)
                await db.commit()
