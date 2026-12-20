"""Bind protected JSON projection to a document revision and server-side HMAC key."""

import hashlib
import hmac
from functools import partial

from app.blazecore_native_gate.adapters.document import MAX_NATIVE_BYTES
from app.core_catalog_fields.domain.codec import project_record, source_record
from app.core_configs_catalog.domain import native_json_view as projection
from app.core_configs_catalog.domain.native_json_view import MARKER, NativeJsonEditError
from app.credential_material.adapters.deployment_key import deployment_key


def _sign(config_id: str, revision: int, path: str) -> dict[str, str]:
    try:
        secret = deployment_key()
    except ValueError:
        raise NativeJsonEditError("Native JSON guard key is unavailable") from None
    message = f"waylane-native-json-v1:{config_id}:{revision}:{path}".encode()
    return {MARKER: hmac.new(secret, message, hashlib.sha256).hexdigest()[:24]}


def protected_json_document(entries: list[dict], config_id: str, revision: int) -> list[dict]:
    return projection.protected_json_document(entries, partial(_sign, config_id, revision))


def apply_protected_json_document(entries: list[dict], edited: list[dict],
                                  config_id: str, revision: int) -> list[dict]:
    return projection.apply_protected_json_document(
        entries, edited, partial(_sign, config_id, revision), max_patch_bytes=MAX_NATIVE_BYTES * 3,
    )


def protected_document_v1(entries: list[dict], config_id: str, revision: int) -> dict:
    return projection.protected_document_v1(entries, partial(_sign, config_id, revision), source_record=source_record)


def apply_document_v1(entries: list[dict], edited: dict, config_id: str, revision: int) -> list[dict]:
    return projection.apply_document_v1(
        entries, edited, partial(_sign, config_id, revision), source_record=source_record, project_record=project_record,
    )
