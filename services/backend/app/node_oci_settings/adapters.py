"""Keep credential protection and Node persistence behind the administrative registry port."""

from datetime import UTC, datetime

from sqlalchemy import delete, func, insert, select, update

from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_operations, node_agent_registrations, node_agent_registry_settings
from app.node_image_repositories import image_repository
from app.node_oci_settings.domain import Credentials, Registry
from app.node_shared_ghcr import shared_ghcr_metadata
from app.operation.tls_presets import encrypt_private_key


class SQLRegistryStore:
    def __init__(self, db):
        self.db = db

    async def node(self, node, *, lock):
        fields = node_agent_registrations.c
        query = select(fields.node_uuid).where(fields.node_uuid == node)
        if lock:
            await begin_immediate_if_sqlite(self.db)
            query = query.with_for_update()
        return bool(await self.db.scalar(query))

    async def preferred(self, node):
        fields = node_agent_registrations.c
        return await self.db.scalar(select(fields.preferred_registry_repository).where(fields.node_uuid == node))

    async def registries(self, node):
        fields = node_agent_registry_settings.c
        rows = (await self.db.execute(select(fields.repository, fields.username, fields.encrypted_password != "").where(
            fields.node_uuid == node,
        ).order_by(fields.repository))).all()
        return [Registry(repo, username, bool(has_secret)) for repo, username, has_secret in rows]

    async def shared_username(self):
        shared = await shared_ghcr_metadata(self.db)
        return shared["username"] if shared["configured"] else None

    async def active_repository(self, node):
        fields = node_agent_operations.c
        row = (await self.db.execute(select(fields.status, fields.image).where(fields.node_uuid == node))).one_or_none()
        return image_repository(row.image) if row and row.status in {"pending", "queued", "running"} else None

    async def credentials(self, node, repository):
        fields = node_agent_registry_settings.c
        row = (await self.db.execute(select(fields.username, fields.encrypted_password).where(
            fields.node_uuid == node, fields.repository == repository,
        ))).one_or_none()
        return Credentials(row.username, row.encrypted_password) if row is not None else None

    async def custom_count(self, node, official):
        table = node_agent_registry_settings
        return await self.db.scalar(select(func.count()).select_from(table).where(
            table.c.node_uuid == node, table.c.repository != official,
        )) or 0

    async def exists(self, node, repository):
        fields = node_agent_registry_settings.c
        return bool(await self.db.scalar(select(fields.repository).where(
            fields.node_uuid == node, fields.repository == repository,
        )))

    def protect(self, secret):
        return encrypt_private_key(secret)

    async def save(self, node, repository, credentials, *, exists):
        table = node_agent_registry_settings
        stmt = (update(table).where(table.c.node_uuid == node, table.c.repository == repository) if exists else
                insert(table).values(node_uuid=node, repository=repository))
        await self.db.execute(stmt.values(username=credentials.username, encrypted_password=credentials.encrypted,
                                          updated_at=datetime.now(UTC)))

    async def select(self, node, repository):
        table = node_agent_registrations
        await self.db.execute(update(table).where(table.c.node_uuid == node).values(
            preferred_registry_repository=repository,
        ))

    async def remove(self, node, repository, fallback):
        table = node_agent_registry_settings
        await self.db.execute(delete(table).where(table.c.node_uuid == node, table.c.repository == repository))
        table = node_agent_registrations
        await self.db.execute(update(table).where(
            table.c.node_uuid == node, table.c.preferred_registry_repository == repository,
        ).values(preferred_registry_repository=fallback))

    async def commit(self):
        await self.db.commit()
