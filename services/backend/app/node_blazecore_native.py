"""Operator-edited BlazeCore JSON; no Xray converter or source dependency.

The full native listener graph is encrypted at rest. The plaintext is returned
only by the explicit privileged editor endpoint and never by ordinary Node APIs.
"""

import json
from datetime import UTC, datetime
from ipaddress import ip_address
from typing import Any, Annotated

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_blazecore_profiles, node_agent_registrations
from app.node_blazecore_access import invalidate_blaze_billing, lock_running_blaze
from app.node_blazecore_contract import BLAZE_MAX_GENERATION
from app.operation.tls_presets import decrypt_private_key, encrypt_private_key

BLAZE_NATIVE_CAPABILITY = "blazecore.native-config.v1"
MAX_NATIVE_BYTES = 90_000
NativeEntry = dict[str, Any]


def validate_native_entries(entries: list[NativeEntry], ports: dict[str, int]) -> list[str]:
    """Reject ownership, privileged listener and port collisions before WSS."""
    if len(entries) > 32:
        raise ValueError("Too many native listeners")
    try:
        raw = json.dumps(entries, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    except (ValueError, TypeError):
        raise ValueError("Invalid native JSON") from None
    if len(raw.encode("utf-8")) > MAX_NATIVE_BYTES:
        raise ValueError("Native configuration is too large")
    names: set[str] = set()
    seen_ports = set(ports.values())
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) - {
            "name", "address", "transport", "protocol", "rules", "dns", "sniff"
        }:
            raise ValueError("Native editor accepts only listener configuration entries")
        name, address = entry.get("name"), entry.get("address")
        if not isinstance(name, str) or not name or len(name) > 128 or name.startswith("waylane-") or name in names:
            raise ValueError("Invalid or duplicated native listener name")
        names.add(name)
        if not isinstance(address, str):
            raise ValueError("A literal listener address is required")
        try:
            host, port_str = address.rsplit(":", 1)
            ip = ip_address(host.strip("[]"))
            port = int(port_str)
        except (ValueError, TypeError):
            raise ValueError("Invalid native listener address") from None
        if port < 1024 or port > 65535 or port in seen_ports:
            raise ValueError("Privileged or conflicting native listener port")
        seen_ports.add(port)
        protocol = entry.get("protocol")
        kind = protocol.get("type") if isinstance(protocol, dict) else None
        if kind == "xhttp" and not (ip.is_private or ip.is_loopback):
            raise ValueError("Managed XHTTP requires a private listener")
        if kind in {"mixed", "socks"} and not ip.is_loopback:
            raise ValueError("Authenticated local proxy must use loopback")
        if kind not in {"xhttp", "mixed", "socks"} or entry.get("transport") != "tcp":
            raise ValueError("Unsupported native listener type")
    return sorted(names)


class BlazeNativeEditorInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: Annotated[int, Field(strict=True, ge=1, le=BLAZE_MAX_GENERATION)]
    expected_revision: Annotated[int, Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)]
    entries: list[NativeEntry] = Field(max_length=32)

    @model_validator(mode="after")
    def bounded_native_json(self):
        # The Node independently validates nested BlazeCore types/rules and
        # performs native binary preflight before CAS reload.
        validate_native_entries(self.entries, {})
        return self


def decode_native_entries(ciphertext: str | None) -> list[NativeEntry]:
    if ciphertext is None:
        return []
    try:
        data = json.loads(decrypt_private_key(ciphertext))
        if not isinstance(data, list):
            raise ValueError
        validate_native_entries(data, {})
        return data
    except (TypeError, ValueError, KeyError):
        raise ValueError("Protected native configuration is unavailable") from None


async def read_native_editor(db: AsyncSession, node_uuid: str) -> dict:
    row = (
        (await db.execute(select(node_agent_blazecore_profiles).where(
            node_agent_blazecore_profiles.c.node_uuid == node_uuid
        ))).mappings().one_or_none()
    )
    try:
        entries = decode_native_entries(row["encrypted_native_config"] if row else None)
    except ValueError:
        raise HTTPException(409, "Protected native configuration is unavailable") from None
    return {"revision": row["revision"] if row else 0, "entries": entries}


async def set_native_editor(db: AsyncSession, node_uuid: str, body: BlazeNativeEditorInput) -> dict:
    if await lock_running_blaze(db, node_uuid, body.expected_generation) is None:
        raise HTTPException(409, "Running managed BlazeCore required")
    capabilities = await db.scalar(select(node_agent_registrations.c.capabilities).where(
        node_agent_registrations.c.node_uuid == node_uuid
    ))
    if BLAZE_NATIVE_CAPABILITY not in (capabilities or []):
        raise HTTPException(409, "Node must support the native BlazeCore editor")
    table = node_agent_blazecore_profiles
    old = (
        (await db.execute(select(table).where(table.c.node_uuid == node_uuid).with_for_update()))
        .mappings().one_or_none()
    )
    revision = old["revision"] if old else 0
    if revision != body.expected_revision or revision >= BLAZE_MAX_GENERATION:
        raise HTTPException(409, "Reload the current BlazeCore profile revision")
    try:
        names = validate_native_entries(body.entries, old["ports"] if old else {})
        protected = encrypt_private_key(json.dumps(
            body.entries, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False
        )) if body.entries else None
    except ValueError:
        raise HTTPException(422, "Invalid or unavailable native BlazeCore configuration") from None
    summary = {"listener_count": len(names), "names": names,
               "ports": [int(entry["address"].rsplit(":", 1)[-1]) for entry in body.entries]} if names else None
    fields = dict(revision=revision + 1, encrypted_native_config=protected,
                  native_summary=summary, status="pending", last_error=None,
                  epoch=None, native_generation=None, reported_at=None, updated_at=datetime.now(UTC))
    if old:
        await db.execute(update(table).where(table.c.node_uuid == node_uuid).values(**fields))
    else:
        await db.execute(insert(table).values(node_uuid=node_uuid, generation=body.expected_generation,
                                              host=None, ports={}, preset_id=None,
                                              certificate_revision=None, **fields))
    await invalidate_blaze_billing(db, node_uuid)
    await db.commit()
    return {"generation": body.expected_generation, "revision": revision + 1,
            "status": "pending", "native_summary": summary}
