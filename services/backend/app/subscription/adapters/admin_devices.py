"""Keep existing UUID, permission and Pydantic projection methods outside the use case."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, select

from app.core_wireguard_deployment.adapters.device_keys import device_keys
from app.db import AsyncSession
from app.db.crud.hwid import delete_subscription_hwid, get_subscription_hwids, reset_subscription_hwids
from app.db.crud.wireguard_leases import device_bindings
from app.db.models import Subscription, node_agent_blazecore_peer_hours
from app.db.tunnel_identity import tunnel_device_id
from app.models.admin import AdminDetails
from app.models.subscription_models import DeviceTunnelTraffic, SubscriptionHWIDListResponse, SubscriptionHWIDResponse
from app.operation.permissions import PermissionDenied, enforce_permission
from app.subscription.application.admin_devices import (
    DeviceOwnerHidden,
    UnknownDevice,
    delete_admin_device,
    resolve_device_owner,
)


async def _attach_tunnel_usage(db: AsyncSession, subject: UUID, devices: list[SubscriptionHWIDResponse]) -> None:
    if not devices:
        return
    by_id = {tunnel_device_id(subject, device.id, device.created_at).hex: device for device in devices}
    c = node_agent_blazecore_peer_hours.c
    query = (
        select(c.device_id, func.sum(c.uplink), func.sum(c.downlink), func.count(c.peer_id.distinct()))
        .where(c.subscription_uuid == subject, c.device_id.in_(by_id))
        .group_by(c.device_id)
    )
    for key, up, down, count in await db.execute(query):
        by_id[key].tunnel_traffic = DeviceTunnelTraffic(upload=str(up), download=str(down), peers=count)


class SqlAdminDevices:
    def __init__(
        self, db: AsyncSession, admin: AdminDetails, uuid: UUID,
        *, visible: Callable[..., Awaitable[Subscription]],
    ):
        self.db, self.admin, self.uuid, self.visible = db, admin, uuid, visible

    def require_subscription_read(self) -> None:
        try:
            enforce_permission(self.admin, "subscriptions", "read")
        except PermissionDenied:
            raise DeviceOwnerHidden from None

    async def lookup(self, scope_action: str) -> Subscription:
        return await self.visible(self.db, self.uuid, self.admin, scope_action=scope_action)

    async def listed(self, uuid: UUID) -> SubscriptionHWIDListResponse:
        rows = await get_subscription_hwids(self.db, uuid)
        views = [SubscriptionHWIDResponse.model_validate(row) for row in rows]
        await _attach_tunnel_usage(self.db, uuid, views)
        indexed = {view.id: view for view in views}
        for binding in await device_bindings(self.db, uuid):
            if view := indexed.get(binding.device_id):
                view.wireguard_addresses.append(binding.address)
                if view.wireguard_public_key is None:
                    _, view.wireguard_public_key = device_keys(binding.key_seed, binding.access_nonce)
        return SubscriptionHWIDListResponse(hwids=views, count=len(views))

    async def delete(self, uuid: UUID, hwid: str) -> bool:
        return await delete_subscription_hwid(self.db, uuid, hwid)

    async def reset(self, uuid: UUID) -> int:
        return await reset_subscription_hwids(self.db, uuid)


class AdminDeviceOperation:
    def __init__(self, visible: Callable[..., Awaitable[Subscription]]):
        self.visible = visible

    def _device_store(self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails) -> SqlAdminDevices:
        return SqlAdminDevices(db, admin, subscription_uuid, visible=self.visible)

    async def _get_hwid_user(self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails, *scope_actions: str):
        try:
            return await resolve_device_owner(self._device_store(db, subscription_uuid, admin), scope_actions)
        except DeviceOwnerHidden:
            raise HTTPException(status_code=404, detail="Subscription not found") from None

    async def get_subscription_hwids(
        self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails
    ) -> SubscriptionHWIDListResponse:
        db_user = await self._get_hwid_user(db, subscription_uuid, admin, "read")
        return await self._device_store(db, subscription_uuid, admin).listed(db_user.uuid)

    async def delete_subscription_hwid(self, db: AsyncSession, subscription_uuid: UUID, hwid: str, admin: AdminDetails) -> dict:
        db_user = await self._get_hwid_user(db, subscription_uuid, admin, "read", "delete")
        try:
            await delete_admin_device(self._device_store(db, subscription_uuid, admin), db_user.uuid, hwid)
        except UnknownDevice:
            raise HTTPException(status_code=404, detail="HWID not found") from None
        return {}

    async def reset_subscription_hwids(self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails) -> dict:
        db_user = await self._get_hwid_user(db, subscription_uuid, admin, "read", "delete")
        count = await self._device_store(db, subscription_uuid, admin).reset(db_user.uuid)
        return {"count": count}
