"""Bind device admission to the existing subscription-scoped registry and outbox."""

from uuid import UUID

from app.db import AsyncSession
from app.db.crud.device_tunnels import TunnelRequest
from app.db.crud.hwid import get_subscription_hwid_by_value, register_subscription_hwid
from app.db.models import SubscriptionHWID
from app.subscription.domain.device_admission import PresentedDevice


class SqlDeviceRegistry:
    def __init__(self, db: AsyncSession, subscription_uuid: UUID, tunnel: TunnelRequest | None = None):
        self.tunnel = tunnel
        self.db, self.subscription_uuid = db, subscription_uuid

    async def find(self, hwid: str) -> SubscriptionHWID | None:
        return await get_subscription_hwid_by_value(self.db, self.subscription_uuid, hwid)

    async def register(self, hwid: str, presented: PresentedDevice, *, limit: int | None) -> bool:
        return await register_subscription_hwid(
            self.db, self.subscription_uuid, hwid, presented.os, presented.version, presented.model, limit=limit, tunnel=self.tunnel,
        )
