"""Atomic persistence over existing subscription delivery and admission tables."""

import hashlib
import json

from sqlalchemy import insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.crud.settings import get_settings, get_settings_for_update
from app.db.models import Settings
from app.db.subscription_firewall import subscription_firewall_config
from app.db.subscription_response_policy import subscription_response_policy
from app.models.settings import Subscription
from app.models.subscription_access import (
    DeviceAdmissionSettings,
    SubscriptionAccessConfig,
    SubscriptionAccessSnapshot,
)
from app.subscription.response_policy import ResponsePolicy


class SubscriptionAccessConflict(Exception):
    """The submitted composite snapshot is stale."""


class SubscriptionAccessUnavailable(Exception):
    """The source settings row is missing."""


def _snapshot(config: SubscriptionAccessConfig, revision: int, legacy_state: dict | None) -> SubscriptionAccessSnapshot:
    encoded = json.dumps(
        {
            "config": config.model_dump(mode="json"),
            "response_revision": revision,
            "legacy_firewall": legacy_state,
        },
        sort_keys=True, ensure_ascii=False, separators=(",", ":"),
    ).encode("utf-8")
    return SubscriptionAccessSnapshot(
        etag="sha256:" + hashlib.sha256(encoded).hexdigest(),
        response_revision=revision, config=config,
    )


async def read_access_snapshot(
    db: AsyncSession, *, settings_row: Settings | None = None, lock: bool = False,
) -> SubscriptionAccessSnapshot:
    if settings_row is None:
        settings_row = await get_settings(db)
    if settings_row is None:
        raise SubscriptionAccessUnavailable

    policy_query = select(subscription_response_policy).where(subscription_response_policy.c.id == 1)
    device_query = select(subscription_firewall_config).where(subscription_firewall_config.c.id == 1)
    if lock:
        policy_query = policy_query.with_for_update()
        device_query = device_query.with_for_update()

    policy_row = (await db.execute(policy_query)).mappings().one_or_none()
    device_row = (await db.execute(device_query)).mappings().one_or_none()
    device_fields = (
        {field: device_row[field] for field in DeviceAdmissionSettings.model_fields}
        if device_row is not None else {}
    )
    config = SubscriptionAccessConfig(
        delivery=Subscription.model_validate(settings_row.subscription),
        responses=ResponsePolicy.model_validate(policy_row["config"]) if policy_row else ResponsePolicy(),
        devices=DeviceAdmissionSettings.model_validate(device_fields),
    )
    legacy = (
        {"enabled": device_row["enabled"], "scenarios": device_row["scenarios"]}
        if device_row is not None else None
    )
    return _snapshot(config, policy_row["revision"] if policy_row else 0, legacy)


async def write_access_snapshot(
    db: AsyncSession, submitted: SubscriptionAccessSnapshot,
) -> tuple[SubscriptionAccessSnapshot, bool]:
    """Lock, compare and commit all changed slices as a single transaction.

    The settings lock serializes with the old settings API. Policy and device
    row locks serialize with their existing writers. Legacy scenario values
    affect the ETag but are never overwritten by the unified editor.
    """
    settings_row = await get_settings_for_update(db)
    current = await read_access_snapshot(db, settings_row=settings_row, lock=True)
    if submitted.etag != current.etag or submitted.response_revision != current.response_revision:
        await db.rollback()
        raise SubscriptionAccessConflict

    if submitted.config == current.config:
        await db.rollback()
        return current, False

    try:
        if submitted.config.delivery != current.config.delivery:
            settings_row.subscription = submitted.config.delivery.model_dump(mode="json")

        if submitted.config.responses != current.config.responses:
            policy_data = submitted.config.responses.model_dump(mode="json")
            revision = current.response_revision
            if revision == 0:
                await db.execute(insert(subscription_response_policy).values(
                    id=1, revision=1, config=policy_data,
                ))
            else:
                written = await db.execute(
                    update(subscription_response_policy)
                    .where(subscription_response_policy.c.id == 1,
                           subscription_response_policy.c.revision == revision)
                    .values(revision=revision + 1, config=policy_data)
                )
                if written.rowcount != 1:
                    await db.rollback()
                    raise SubscriptionAccessConflict

        if submitted.config.devices != current.config.devices:
            device_data = submitted.config.devices.model_dump(mode="json")
            existing = (await db.execute(
                select(subscription_firewall_config.c.id)
                .where(subscription_firewall_config.c.id == 1)
            )).scalar_one_or_none()
            if existing is None:
                await db.execute(insert(subscription_firewall_config).values(
                    id=1, enabled=False, scenarios={}, **device_data,
                ))
            else:
                await db.execute(
                    update(subscription_firewall_config)
                    .where(subscription_firewall_config.c.id == 1)
                    .values(**device_data)
                )

        await db.commit()
    except IntegrityError as error:
        await db.rollback()
        raise SubscriptionAccessConflict from error

    return await read_access_snapshot(db), True
