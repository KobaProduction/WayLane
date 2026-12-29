"""Public Node registration and write-only OCI credential request schemas."""

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.node_oci_settings.domain import safe_registry_text
from app.node_oci_settings.domain.images import valid_repository


class NodeRegistrationView(BaseModel):
    node_uuid: UUID
    display_name: str
    status: str
    node_version: str
    node_image: str | None
    last_seen_at: datetime | None
    observed_ip: str | None
    reported_ipv4: str | None
    reported_ipv6: str | None
    capabilities: list[str]
    machine_metrics: dict[str, Any] | None
    machine_metrics_received_at: datetime | None = None
    connection_mode: Literal["classic", "discovery"]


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
        if value is not None and not safe_registry_text(value):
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


class SharedGHCRWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=1, max_length=128)
    token: str = Field(min_length=1, max_length=1024, repr=False)

    @field_validator("username", "token")
    @classmethod
    def reject_delimiters(cls, value: str) -> str:
        if not value.strip() or not safe_registry_text(value):
            raise ValueError("Empty values and line separators are not valid Registry credentials")
        return value
