"""Load and project managed TLS profiles at the SQL/crypto/transport boundary."""

import json
from datetime import UTC, datetime

from cryptography import x509
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_native_gate.adapters.document import decode_native_entries
from app.blazecore_native_gate.domain.proxy_accounts import proxy_requirements
from app.blazecore_profile.domain import dns_san_matches
from app.db.models import node_agent_blazecore_profiles
from app.db.tls import tls_presets
from app.tls_material.adapters.pems import validate_certificate_pair
from app.tls_material.adapters.vault import decrypt_private_key


def certificate_covers_host(certificate: str, host: str) -> bool:
    try:
        leaf = x509.load_pem_x509_certificate(certificate.encode())
        names = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        if leaf.not_valid_before_utc > datetime.now(UTC) or leaf.not_valid_after_utc <= datetime.now(UTC):
            return False
    except (ValueError, x509.ExtensionNotFound):
        return False
    return any(dns_san_matches(host, name) for name in names.get_values_for_type(x509.DNSName))


async def load_certificate(
    db: AsyncSession, preset_id: str, host: str,
) -> tuple[dict, str]:
    query = select(tls_presets).where(tls_presets.c.id == preset_id)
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
    from app.core_configs_catalog.adapters.document import is_document_source

    ciphertext = row.get("encrypted_native_config")
    if is_document_source(ciphertext):
        raise ValueError("Saved profile requires a confirmed document operation")
    body = await _profile_base(db, row)
    body["native_entries"] = decode_native_entries(ciphertext)
    proxy_requirements(body, modern=False)
    return _bounded_payload(body)


async def document_profile_payload(db: AsyncSession, row: dict) -> dict:
    """Exact candidate for an explicitly negotiated, revision-pinned operation."""
    from app.core_configs_catalog.adapters.document import is_document_source, read_source

    ciphertext = row.get("encrypted_native_config")
    if not is_document_source(ciphertext):
        raise ValueError("A tagged BlazeCore document is required")
    body = await _profile_base(db, row)
    body["document"] = read_source(ciphertext)["document"]
    if required := proxy_requirements(body["document"]):
        body["required_capabilities"] = required
    return _bounded_payload(body)


def public_profile(row: dict | None) -> dict:
    if row is None:
        return {"configured": False, "revision": 0, "ports": {}, "experimental": True}
    return {k: row[k] for k in ("generation", "revision", "applied_revision", "host", "ports",
                                "preset_id", "certificate_revision", "source_config_id",
                                "source_config_revision", "status", "last_error", "reported_at")} | {
        "configured": True, "experimental": True, "native_summary": row.get("native_summary"),
    }


async def mark_profile_error(db: AsyncSession, row: dict, code: str) -> None:
    await db.execute(update(node_agent_blazecore_profiles).where(
        node_agent_blazecore_profiles.c.node_uuid == row["node_uuid"],
        node_agent_blazecore_profiles.c.generation == row["generation"],
        node_agent_blazecore_profiles.c.revision == row["revision"],
    ).values(status="error", last_error=code, reported_at=datetime.now(UTC)))
    await db.commit()
