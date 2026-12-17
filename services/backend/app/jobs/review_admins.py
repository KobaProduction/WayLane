"""
Review admin data limits and flip active admins to limited when they exceed data_limit.

The reverse transition happens synchronously in the operation layer:
- _modify_admin: when data_limit is raised or cleared
- _reset_admin_usage: when used_traffic is zeroed

record_usages increments used_traffic without loading admin objects, so this job
handles the active to limited transition and removes affected users from nodes.
"""

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime as dt

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import scheduler
from app.admin_access.adapters.role_reconciliation import limit_exceeded_admins
from app.db import GetDB
from app.db.crud.admin import (
    bulk_create_admin_notification_reminders,
    get_usage_percentage_reached_admins,
)
from app.db.models import Admin, AdminNotificationReminder, ReminderType
from app.models.admin import AdminDetails, AdminRoleData
from app.models.admin_role import RoleLimits
from app.models.validators import ListValidator
from app.notification_delivery.adapters import events as notification
from app.notification_delivery.application import send_admin_usage_warnings
from app.notification_delivery.domain import AdminUsageCandidate
from app.observability.adapters.logging import get_logger
from app.settings import notification_enable
from config import job_settings, runtime_settings

logger = get_logger("review-admins")


def _admin_usage_warning_details(admin: Admin) -> AdminDetails:
    return AdminDetails(
        id=admin.id,
        username=admin.username,
        used_traffic=int(admin.used_traffic or 0),
        data_limit=admin.data_limit,
        status=admin.status,
        profile_title=admin.profile_title,
        support_url=admin.support_url,
        custom_variables=admin.custom_variables or [],
        notification_enable=admin.notification_enable,
        sub_template=admin.sub_template,
        note=admin.note,
        role=AdminRoleData.model_validate(admin.role) if admin.role else None,
        permission_overrides=RoleLimits.model_validate(admin.permission_overrides)
        if admin.permission_overrides
        else None,
    )


class _AdminUsageWarnings:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.rows: dict[int, Admin] = {}

    async def find_due(self, threshold: int) -> list[AdminUsageCandidate]:
        rows = await get_usage_percentage_reached_admins(self.db, threshold)
        self.rows = {admin.id: admin for admin in rows}
        return [AdminUsageCandidate(admin.id, admin.used_traffic, admin.data_limit) for admin in rows]

    async def lock_and_find_recorded(self, admin_ids: list[int], threshold: int) -> set[int]:
        # Serialize the second reminder check with reminder writers and other workers.
        await self.db.execute(select(Admin.id).where(Admin.id.in_(admin_ids)).with_for_update())
        result = await self.db.execute(
            select(AdminNotificationReminder.admin_id).where(
                AdminNotificationReminder.admin_id.in_(admin_ids),
                AdminNotificationReminder.type == ReminderType.data_usage,
                AdminNotificationReminder.threshold == threshold,
            )
        )
        return set(result.scalars().all())

    def prepare(self, admin_id: int, usage_percentage: int, threshold: int) -> Callable[[], Awaitable[None]]:
        details = _admin_usage_warning_details(self.rows[admin_id])

        async def dispatch() -> None:
            await notification.admin_usage_limit_reached(details, usage_percentage, threshold)

        return dispatch

    def send_failed(self, admin_id: int, error: Exception) -> None:
        logger.error(f"Failed to send usage limit warning to admin {admin_id}: {error}")

    async def record(self, admin_ids: list[int], threshold: int) -> None:
        await bulk_create_admin_notification_reminders(self.db, [
            {"admin_id": admin_id, "type": ReminderType.data_usage, "threshold": threshold} for admin_id in admin_ids
        ])


async def _send_usage_limit_warning_notifications(db: AsyncSession) -> None:
    admin_notify = (await notification_enable()).admin
    if not admin_notify.usage_limit_warning:
        return
    thresholds = ListValidator.normalize_percentage_list_input(
        admin_notify.usage_limit_warning_percentages,
        strict=False,
    )
    await send_admin_usage_warnings(thresholds or [], _AdminUsageWarnings(db))


async def limit_admins_job():
    """Send warning notifications and flip active admins to limited when they exceed data_limit."""
    async with GetDB() as db:
        await _send_usage_limit_warning_notifications(db)
        await limit_exceeded_admins(db, logger=logger)


if runtime_settings.role.runs_scheduler:
    scheduler.add_job(
        limit_admins_job,
        "interval",
        seconds=job_settings.review_admin_limits_interval,
        coalesce=True,
        max_instances=1,
        start_date=dt.now(UTC),
        id="limit_admins",
        replace_existing=True,
    )
