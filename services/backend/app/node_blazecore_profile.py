"""Managed TLS endpoints for the pinned BlazeCore release.

A profile is desired configuration, not listener readiness or a commercial
entitlement. Secrets are materialized only for an authenticated Node frame.
"""
import json
import re
from datetime import UTC, datetime
from typing import Annotated, Literal

from cryptography import x509
from pydantic import UUID4, BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import node_agent_blazecore_profiles
from app.db.tls import tls_presets
from app.node_blazecore_contract import BLAZE_MAX_GENERATION
from app.node_blazecore_native import decode_native_entries
from app.operation.tls_presets import decrypt_private_key, validate_certificate_pair

BLAZE_PROFILE_CAPABILITY = "blazecore.profile.v1"
BLAZE_SWAP_CAPABILITY = "blazecore.swap.v1"
PROFILE_PROTOCOLS = ("vless", "vmess", "trojan")
PROFILE_ERRORS = frozenset({"invalid_profile", "stale_profile", "profile_conflict", "profile_unavailable",
                            "profile_preflight", "profile_rejected", "profile_uncertain",
                            "profile_recovery_required", "profile_restart_required"})
Port = Annotated[int, Field(strict=True, ge=1024, le=65535)]
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def valid_host(host: str) -> bool:
    parts = host.split(".")
    return (len(host) <= 253 and len(parts) >= 2 and not parts[-1].isdigit()
            and all(_HOST_LABEL.fullmatch(part) for part in parts))


class BlazeProfileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: int = Field(strict=True, ge=1, le=BLAZE_MAX_GENERATION)
    expected_revision: int = Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)
    host: str | None = Field(default=None, max_length=253)
    preset_id: UUID4 | None = None
    ports: dict[Literal["vless", "vmess", "trojan"], Port] = Field(default_factory=dict, max_length=3)

    @field_validator("host")
    @classmethod
    def dns_host(cls, value):
        if value is not None and not valid_host(value):
            raise ValueError("A lowercase DNS hostname is required")
        return value

    @model_validator(mode="after")
    def endpoint_shape(self):
        if self.ports:
            if self.host is None or self.preset_id is None or len(set(self.ports.values())) != len(self.ports):
                raise ValueError("Enabled endpoints require a TLS preset, hostname and distinct ports")
        elif self.host is not None or self.preset_id is not None:
            raise ValueError("Disabled profile must omit hostname and TLS preset")
        return self


def certificate_covers_host(certificate: str, host: str) -> bool:
    try:
        leaf = x509.load_pem_x509_certificate(certificate.encode())
        names = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        if leaf.not_valid_before_utc > datetime.now(UTC) or leaf.not_valid_after_utc <= datetime.now(UTC):
            return False
    except (ValueError, x509.ExtensionNotFound):
        return False
    for name in names.get_values_for_type(x509.DNSName):
        name = name.lower()
        if name == host or (name.startswith("*.") and host.count(".") == name.count(".")
                            and host.endswith(name[1:])):
            return True
    return False


async def load_certificate(
    db: AsyncSession, preset_id: str, host: str, *, for_binding: bool = False,
) -> tuple[dict, str]:
    query = select(tls_presets).where(tls_presets.c.id == preset_id)
    if for_binding:
        # Keep the parent through the foreign-key write without blocking non-key rotation.
        query = query.with_for_update(read=True, key_share=True)
    row = (await db.execute(query)).mappings().one_or_none()
    if not row or not certificate_covers_host(row["certificate_pem"], host):
        raise ValueError("TLS preset is missing, expired or does not cover the hostname")
    key = decrypt_private_key(row["encrypted_private_key"])
    validate_certificate_pair(row["certificate_pem"], key)
    return dict(row), key


async def _profile_base(db: AsyncSession, row: dict) -> dict:
    body = {"revision": row["revision"], "host": row["host"], "ports": row["ports"]}
    if row["ports"]:
        cert, key = await load_certificate(db, row["preset_id"], row["host"])
        if cert["revision"] != row["certificate_revision"]:
            raise ValueError("TLS preset revision changed; reapply profile")
        body.update(certificate=cert["certificate_pem"], private_key=key)
    return body


def _bounded_payload(body: dict) -> dict:
    if len(json.dumps(body, separators=(",", ":")).encode()) > 170_000:
        raise ValueError("Native profile exceeds wire limit")
    return body


async def profile_payload(db: AsyncSession, row: dict) -> dict:
    """Existing native-entry transport. A confirmed v1 configuration must never downgrade."""
    from app.core_configs_catalog.document import is_document_source

    ciphertext = row.get("encrypted_native_config")
    if is_document_source(ciphertext):
        raise ValueError("Saved profile requires a confirmed document operation")
    body = await _profile_base(db, row)
    body["native_entries"] = decode_native_entries(ciphertext)
    return _bounded_payload(body)


async def document_profile_payload(db: AsyncSession, row: dict) -> dict:
    """Exact candidate for an explicitly negotiated, revision-pinned operation."""
    from app.core_configs_catalog.document import is_document_source, read_source

    ciphertext = row.get("encrypted_native_config")
    if not is_document_source(ciphertext):
        raise ValueError("A tagged BlazeCore document is required")
    body = await _profile_base(db, row)
    body["document"] = read_source(ciphertext)["document"]
    return _bounded_payload(body)


def public_profile(row: dict | None) -> dict:
    if row is None:
        return {"configured": False, "revision": 0, "ports": {}, "experimental": True}
    return {k: row[k] for k in ("generation", "revision", "applied_revision", "host", "ports",
                                "preset_id", "certificate_revision", "source_config_id",
                                "source_config_revision", "status", "last_error", "reported_at")} | {
        "configured": True, "experimental": True, "native_summary": row.get("native_summary"),
    }


class BlazeProfileResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=1, le=BLAZE_MAX_GENERATION)
    epoch: UUID4 | None = None
    native_generation: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,19}$")
    status: Literal["applied", "error"]
    error_code: str | None = None

    @model_validator(mode="after")
    def result_shape(self):
        if self.status == "applied":
            if self.error_code is not None or self.epoch is None or self.native_generation is None:
                raise ValueError("Incomplete BlazeCore apply receipt")
            if int(self.native_generation) > 2**64 - 1:
                raise ValueError("Native generation exceeds uint64")
        elif self.error_code not in PROFILE_ERRORS or self.epoch is not None or self.native_generation is not None:
            raise ValueError("Invalid BlazeCore failure receipt")
        return self


async def mark_profile_error(db: AsyncSession, row: dict, code: str) -> None:
    await db.execute(update(node_agent_blazecore_profiles).where(
        node_agent_blazecore_profiles.c.node_uuid == row["node_uuid"],
        node_agent_blazecore_profiles.c.generation == row["generation"],
        node_agent_blazecore_profiles.c.revision == row["revision"],
    ).values(status="error", last_error=code, reported_at=datetime.now(UTC)))
    await db.commit()
