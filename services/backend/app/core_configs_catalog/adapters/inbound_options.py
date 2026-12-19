"""Offer managed listener tags without exposing profiles or loading the Xray runtime."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.scoped_grants import managed_tags
from app.db.models import (
    blazecore_saved_configs as saved,
    node_agent_blazecore_profiles as profiles,
    node_agent_xray_managed_inbounds as managed,
)


async def shared_inbound_names(db: AsyncSession) -> set[str]:
    names = set(await db.scalars(select(managed.c.inbound_tag).distinct()))
    for table in (saved, profiles):
        for ciphertext in await db.scalars(select(table.c.encrypted_native_config)):
            names.update(managed_tags(ciphertext))
    return names
