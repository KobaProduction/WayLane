"""Stage the same preset rotation for each deployed engine."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.tls_material.adapters.blaze import stage_blaze
from app.xray_resources.adapters import queue_xray_refresh
from app.xray_tls_refresh.adapters import SqlTlsRefresh
from app.xray_tls_refresh.application import XrayCertificateRefresh
from app.xray_tls_refresh.domain import Dispatch


class CoreCertificateRefresh:
    def __init__(self, db):
        self.db = db
        self.xray = XrayCertificateRefresh(SqlTlsRefresh(db, queue_xray_refresh))

    async def stage(self, preset, now):
        result = await self.xray.stage(preset, now)
        scheduled = await stage_blaze(self.db, preset, now)
        return Dispatch(result.bound + scheduled, result.queued + scheduled, result.deferred)

    async def retry(self, node, now):
        return await self.xray.retry(node, now)


def certificate_refresh(db: AsyncSession) -> CoreCertificateRefresh:
    return CoreCertificateRefresh(db)
