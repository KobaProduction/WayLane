"""Keep existing UUID, permission and Pydantic projection methods outside the use case."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from app.db import AsyncSession
from app.db.crud.hwid import delete_subscription_hwid, get_subscription_hwids, reset_subscription_hwids
from app.db.models import Subscription
from app.models.admin import AdminDetails
from app.models.subscription_models import SubscriptionHWIDListResponse, SubscriptionHWIDResponse
from app.operation.permissions import PermissionDenied, enforce_permission
from app.subscription.application.admin_devices import DeviceOwnerHidden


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
        return SubscriptionHWIDListResponse(hwids=views, count=len(views))

    async def delete(self, uuid: UUID, hwid: str) -> bool:
        return await delete_subscription_hwid(self.db, uuid, hwid)

    async def reset(self, uuid: UUID) -> int:
        return await reset_subscription_hwids(self.db, uuid)
