"""SQL read and write adapters for administrative AWG state, not the binary delivery channel."""

from datetime import UTC, datetime

from sqlalchemy import insert, select, update

from app.awg_control.domain import Current
from app.awg_control.domain.profile import validate_profile
from app.core_runtime.adapters.wireguard import WireGuardConfig
from app.core_runtime.domain.credentials import validate_wireguard_key
from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_awg_desired, node_agent_registrations


class SQLDesiredState:
    def __init__(self, db):
        self.db = db

    async def public_status(self, node):
        fields = node_agent_awg_desired.c
        query = select(fields.generation, fields.applied_generation, fields.action, fields.runtime_status.label("status"),
                       fields.last_error.label("error_code"), fields.reported_at).where(fields.node_uuid == node)
        row = (await self.db.execute(query)).mappings().one_or_none()
        return dict(row) if row is not None else None

    async def lock(self):
        await begin_immediate_if_sqlite(self.db)

    async def approved_capabilities(self, node):
        fields = node_agent_registrations.c
        row = (await self.db.execute(select(fields.status, fields.capabilities).where(
            fields.node_uuid == node))).one_or_none()
        return frozenset(row.capabilities or []) if row and row.status == "approved" else None

    async def current(self, node):
        fields = node_agent_awg_desired.c
        row = (await self.db.execute(select(fields.generation, fields.runtime_status, fields.config).where(
            fields.node_uuid == node))).one_or_none()
        return Current(row.generation, row.runtime_status, row.config) if row is not None else None

    async def persist(self, node, action, generation, config, *, exists):
        table = node_agent_awg_desired
        query = update(table).where(table.c.node_uuid == node) if exists else insert(table).values(node_uuid=node)
        await self.db.execute(query.values(generation=generation, action=action, config=config, runtime_status="pending",
                                           last_error=None, updated_at=datetime.now(UTC)))
        await self.db.commit()


def validate_awg_config(value: dict | None) -> dict | None:
    return validate_profile(value, WireGuardConfig, validate_wireguard_key)
