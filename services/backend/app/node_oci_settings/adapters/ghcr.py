"""Exchange the panel secret only at GHCR, for one allowlisted package and pull scope."""

import asyncio
import json
import re
from dataclasses import dataclass, field
from datetime import datetime

import httpx
from sqlalchemy import select

from app.db.models import node_shared_registry_credentials as credentials
from app.node_oci_settings.domain.images import GHCR_NODE_REPOSITORY, image_repository
from app.tls_material.adapters.vault import decrypt_private_key

BLAZE_REPOSITORY = "ghcr.io/kobaproduction/blazecore"
PULL_CAPABILITY = "ghcr.pull.v1"
AGENT_PULL_CAPABILITY = "node.ghcr-pull.v1"
_TOKEN = re.compile(r"[a-zA-Z0-9._~+/-]{1,2046}={0,2}")


@dataclass(frozen=True, slots=True)
class SharedKey:
    username: str
    encrypted: str = field(repr=False)
    updated_at: datetime


async def panel_key(db) -> SharedKey | None:
    fields = credentials.c
    result = await db.execute(select(fields.username, fields.encrypted_token, fields.updated_at).where(
        fields.registry == "ghcr",
    ))
    row = result.one_or_none()
    return SharedKey(*row) if row else None


async def _read_bearer(response: httpx.Response) -> str:
    response.raise_for_status()
    body = bytearray()
    async for chunk in response.aiter_bytes(chunk_size=8192):
        body.extend(chunk)
        if len(body) > 16384:
            raise ValueError("Invalid GHCR response")
    data = json.loads(body)
    bearer = data.get("token") if isinstance(data, dict) else None
    if not isinstance(bearer, str) or not _TOKEN.fullmatch(bearer):
        raise ValueError("Invalid GHCR bearer")
    return bearer


async def exchange(client: httpx.AsyncClient, key: SharedKey, repository: str) -> str:
    if repository not in {GHCR_NODE_REPOSITORY, BLAZE_REPOSITORY}:
        raise ValueError("Not a managed GHCR package")
    password = decrypt_private_key(key.encrypted)
    params = {"service": "ghcr.io", "scope": f"repository:{repository.removeprefix('ghcr.io/')}:pull"}
    async with client.stream(
        "GET", "https://ghcr.io/token", params=params, follow_redirects=False,
        auth=httpx.BasicAuth(key.username, password),
    ) as response:
        bearer = await _read_bearer(response)
    if bearer == password:
        raise ValueError("Invalid GHCR exchange")
    return bearer


async def pull_grant(db, image: str) -> dict[str, str]:
    repository = image_repository(image)
    if repository not in {GHCR_NODE_REPOSITORY, BLAZE_REPOSITORY}:
        raise ValueError("Invalid managed GHCR image")
    key = await panel_key(db)
    if not key:
        return {}
    try:
        async with asyncio.timeout(5), httpx.AsyncClient(trust_env=False, timeout=4) as client:
            return {"registry_token": await exchange(client, key, repository)}
    except (httpx.HTTPError, ValueError, TimeoutError) as exc:
        raise ValueError("GHCR pull authorization unavailable") from exc


async def probe_package(client: httpx.AsyncClient, key: SharedKey, repository: str) -> str:
    """Check actual package visibility; issuing a token alone does not establish read access."""
    try:
        async with asyncio.timeout(8):
            grant = await exchange(client, key, repository)
            package = repository.removeprefix("ghcr.io/")
            async with client.stream(
                "GET", f"https://ghcr.io/v2/{package}/tags/list", params={"n": 1},
                headers={"Authorization": f"Bearer {grant}"}, follow_redirects=False,
            ) as response:
                response.raise_for_status()
                return "allowed" if response.status_code == 200 else "unavailable"
    except httpx.HTTPStatusError as exc:
        return {401: "denied", 403: "denied", 404: "missing"}.get(exc.response.status_code, "unavailable")
    except (httpx.HTTPError, ValueError, TimeoutError):
        return "unavailable"


async def check_shared_access(db) -> dict[str, str]:
    key = await panel_key(db)
    if not key:
        return {"node": "unconfigured", "blazecore": "unconfigured"}
    async with httpx.AsyncClient(trust_env=False, timeout=4) as client:
        node, blaze = await asyncio.gather(
            probe_package(client, key, GHCR_NODE_REPOSITORY), probe_package(client, key, BLAZE_REPOSITORY),
        )
    return {"node": node, "blazecore": blaze}
