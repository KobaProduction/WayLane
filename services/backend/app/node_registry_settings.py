"""Node-scoped OCI Registry settings with encrypted write-only credentials."""
from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_registry_settings
from app.node_image_repositories import GHCR_NODE_REPOSITORY, image_repository, valid_repository
from app.operation.tls_presets import decrypt_private_key


class RegistryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repository: str
    username: str = Field(default="", max_length=128)
    password: str | None = Field(default=None, max_length=1024)
    set_default: bool = False

    @field_validator("repository")
    @classmethod
    def approved_repository(cls, value: str) -> str:
        if not valid_repository(value):
            raise ValueError("Expected a complete OCI image repository, not a URL or mutable tag")
        return value

    @field_validator("username", "password")
    @classmethod
    def safe_credentials(cls, value: str | None) -> str | None:
        if value is not None and any(character in value for character in ("\r", "\n", "\x00")):
            raise ValueError("Registry credentials must not contain control line separators")
        return value


class RegistryDefault(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repository: str

    @field_validator("repository")
    @classmethod
    def approved_repository(cls, value: str) -> str:
        if not valid_repository(value):
            raise ValueError("Invalid OCI repository")
        return value


class RegistryDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repository: str

    @field_validator("repository")
    @classmethod
    def approved_repository(cls, value: str) -> str:
        if not valid_repository(value):
            raise ValueError("Invalid OCI repository")
        return value


async def transport_registry(db: AsyncSession, node_uuid: str, image: str) -> dict:
    repository = image_repository(image)
    if not repository:
        raise ValueError("Invalid registry image")
    row = (await db.execute(select(node_agent_registry_settings).where(
        node_agent_registry_settings.c.node_uuid == node_uuid,
        node_agent_registry_settings.c.repository == repository,
    ))).mappings().one_or_none()
    if row is None and repository != GHCR_NODE_REPOSITORY:
        raise ValueError("Registry is no longer configured for this Node")
    if repository == GHCR_NODE_REPOSITORY and not (row and row["encrypted_password"]):
        from app.node_shared_ghcr import effective_shared_ghcr
        shared = await effective_shared_ghcr(db)
        if shared is not None:
            return {"repository": repository, "username": shared[0], "password": shared[1]}
    return {"repository": repository, "username": (row["username"] or "") if row else "",
            "password": decrypt_private_key(row["encrypted_password"]) if row and row["encrypted_password"] else ""}
