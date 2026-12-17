from uuid import UUID

from app.db import AsyncSession
from app.models.admin import AdminDetails
from app.models.subscription_models import SubscriptionHWIDListResponse
from app.operation import BaseOperation
from app.subscription.adapters.admin_devices import SqlAdminDevices
from app.subscription.application.admin_devices import (
    DeviceOwnerHidden,
    UnknownDevice,
    delete_admin_device,
    resolve_device_owner,
)


class HWIDOperation(BaseOperation):
    def _device_store(self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails) -> SqlAdminDevices:
        return SqlAdminDevices(db, admin, subscription_uuid, visible=self.get_validated_subscription_by_uuid)

    async def _get_hwid_user(self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails, *scope_actions: str):
        try:
            return await resolve_device_owner(self._device_store(db, subscription_uuid, admin), scope_actions)
        except DeviceOwnerHidden:
            await self.raise_error(message="Subscription not found", code=404)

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
            await self.raise_error(message="HWID not found", code=404)
        return {}

    async def reset_subscription_hwids(self, db: AsyncSession, subscription_uuid: UUID, admin: AdminDetails) -> dict:
        db_user = await self._get_hwid_user(db, subscription_uuid, admin, "read", "delete")
        count = await self._device_store(db, subscription_uuid, admin).reset(db_user.uuid)
        return {"count": count}
