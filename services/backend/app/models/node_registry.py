"""Write-only per-Node and shared OCI registry credential request schemas."""

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.node_oci_settings.domain import safe_registry_text
from app.node_oci_settings.domain.images import valid_repository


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
