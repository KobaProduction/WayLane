"""Operator-owned configuration; no OAuth credentials or endpoint hints from requests."""

from urllib.parse import urlsplit

from pydantic import AnyHttpUrl, Field, SecretStr, model_validator
from pydantic_settings import SettingsConfigDict

from config import EnvSettings

MCP_PATH = "/mcp"
METADATA_PATH = "/.well-known/oauth-protected-resource" + MCP_PATH
CONNECT_SCOPE = "waylane:mcp"


def https_url(value: AnyHttpUrl | None):
    parts = urlsplit(str(value)) if value is not None else None
    if not parts or parts.scheme != "https" or not parts.hostname or parts.username is not None:
        raise ValueError("Enabled MCP requires absolute HTTPS URLs without user information")
    if parts.query or parts.fragment:
        raise ValueError("MCP endpoint URLs must not have a query or a fragment")
    return parts


class ManagementMcpSettings(EnvSettings):
    model_config = SettingsConfigDict(
        env_prefix="WAYLANE_MCP_",
        env_ignore_empty=True,
        hide_input_in_errors=True,
        url_preserve_empty_path=True,
    )
    enabled: bool = False
    resource_url: AnyHttpUrl | None = None
    issuer_url: AnyHttpUrl | None = None
    introspection_url: AnyHttpUrl | None = None
    introspection_client_id: str = Field("", max_length=256)
    introspection_client_secret: SecretStr = SecretStr("")
    allowed_clients: frozenset[str] = Field(default_factory=frozenset, max_length=100)
    max_token_seconds: int = Field(600, ge=60, le=900)

    @model_validator(mode="after")
    def configured(self):
        if not self.enabled:
            return self
        resource = https_url(self.resource_url)
        issuer = https_url(self.issuer_url)
        introspection = https_url(self.introspection_url)
        if resource.path != MCP_PATH:
            raise ValueError("The MCP resource URL must end in exactly /mcp")
        if issuer.netloc != introspection.netloc:
            raise ValueError("The introspection URL must belong to the configured HTTPS issuer origin")
        if not self.introspection_client_id.strip() or not self.introspection_client_secret.get_secret_value():
            raise ValueError("MCP requires confidential introspection credentials")
        if not self.allowed_clients or not all(client.strip() for client in self.allowed_clients):
            raise ValueError("MCP requires at least one explicitly allowed OAuth client ID")
        return self
