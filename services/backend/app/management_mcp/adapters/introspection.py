"""RFC 7662 resource-server verifier; failures deny access and are never cached."""

import json
from time import time
from urllib.parse import quote_plus

import httpx
from anyio import fail_after
from mcp.server.auth.provider import AccessToken
from pydantic import BaseModel, ConfigDict, Field

from .transport_config import ManagementMcpSettings

MAX_TOKEN_LENGTH = 8192
MAX_INTROSPECTION_BYTES = 16384
INTROSPECTION_TIMEOUT = 4


class TokenState(BaseModel):
    model_config = ConfigDict(strict=True, hide_input_in_errors=True)

    active: bool
    token_type: str
    iss: str
    aud: str | list[str]
    client_id: str = Field(min_length=1, max_length=256, pattern=r"^[!-~]+$")
    sub: str = Field(min_length=1, max_length=256, pattern=r"^[!-~]+$")
    iat: int
    exp: int
    nbf: int | None = None
    scope: str = Field(max_length=8192, pattern=r"^[\x21\x23-\x5B\x5D-\x7E ]*$")

    def current(self, max_seconds: int, now: int) -> bool:
        return (
            self.iat <= now < self.exp and self.exp - self.iat <= max_seconds and (self.nbf is None or self.nbf <= now)
        )

    def valid_for(self, settings: ManagementMcpSettings, now: int) -> bool:
        audience = [self.aud] if isinstance(self.aud, str) else self.aud
        return (
            self.active
            and self.token_type.lower() == "bearer"
            and self.iss == str(settings.issuer_url)
            and audience == [str(settings.resource_url)]
            and self.client_id in settings.allowed_clients
            and self.current(settings.max_token_seconds, now)
        )


async def read_state(response: httpx.Response) -> TokenState | None:
    if response.status_code != 200 or not response.headers.get("content-type", "").startswith("application/json"):
        return None
    if response.headers.get("content-encoding", "identity") != "identity":
        return None
    body = bytearray()
    async for batch in response.aiter_bytes(chunk_size=4096):
        body.extend(batch)
        if len(body) > MAX_INTROSPECTION_BYTES:
            return None
    return TokenState.model_validate(json.loads(body))


def basic_credentials(settings: ManagementMcpSettings) -> httpx.BasicAuth:
    return httpx.BasicAuth(
        quote_plus(settings.introspection_client_id),
        quote_plus(settings.introspection_client_secret.get_secret_value()),
    )


class IntrospectionVerifier:
    def __init__(self, client: httpx.AsyncClient, settings: ManagementMcpSettings):
        self.client = client
        self.settings = settings

    async def verify_token(self, token: str) -> AccessToken | None:
        if not token or len(token) > MAX_TOKEN_LENGTH or any(not 33 <= ord(char) <= 126 for char in token):
            return None
        try:
            with fail_after(INTROSPECTION_TIMEOUT):
                state = await self._state(token)
        except httpx.HTTPError, TimeoutError, ValueError:
            return None
        if state is None or not state.valid_for(self.settings, int(time())):
            return None
        return self._access_token(state, token)

    def _access_token(self, state: TokenState, token: str) -> AccessToken:
        return AccessToken(
            token=token,
            client_id=state.client_id,
            subject=state.sub,
            claims={"iss": state.iss},
            scopes=list(dict.fromkeys(state.scope.split())),
            resource=str(self.settings.resource_url),
            expires_at=state.exp,
        )

    async def _state(self, token: str) -> TokenState | None:
        async with self.client.stream(
            "POST",
            str(self.settings.introspection_url),
            data={"token": token, "token_type_hint": "access_token"},
            auth=basic_credentials(self.settings),
            headers={"Accept": "application/json", "Accept-Encoding": "identity"},
            follow_redirects=False,
        ) as response:
            return await read_state(response)
