"""Operator-edited BlazeCore JSON; no Xray converter or source dependency.

The full native listener graph is encrypted at rest. The plaintext is returned
only by the explicit privileged editor endpoint and never by ordinary Node APIs.
"""

import json
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.blazecore_control.domain.release import BLAZE_MAX_GENERATION
from app.blazecore_native_gate.domain.validation import (
    MAX_NATIVE_BYTES,
    NativeEntry,
    validate_entry_shapes,
    validate_rule_bindings,
)
from app.blazecore_xhttp.adapters import XHTTPPublication, validate_xhttp_publications
from app.tls_material.adapters.vault import decrypt_private_key

__all__ = [
    "BLAZE_DOCUMENT_CAPABILITY", "BLAZE_NATIVE_CAPABILITY", "MAX_NATIVE_BYTES", "BlazeDocumentEditorInput",
    "BlazeNativeEditorInput", "decode_native_entries", "validate_document_entries", "validate_native_entries",
]

BLAZE_NATIVE_CAPABILITY = "blazecore.native-config"
BLAZE_DOCUMENT_CAPABILITY = "blazecore.document.v1"


def _check_profile_references(entries: list[NativeEntry]) -> None:
    from app.core_configs_catalog.domain.anti_dpi import _profile_names, _referenced_names

    if _referenced_names(entries) - _profile_names(entries).keys():
        raise ValueError("Native Anti-DPI references an unknown profile")


def validate_native_entries(entries: list[NativeEntry], ports: dict[str, int]) -> list[str]:
    """Bound legacy pilot entries before the Node's native CLI preflight."""
    listeners = validate_entry_shapes(entries, ports, modern=False)
    _check_profile_references(entries)
    return listeners


def validate_document_entries(entries: list[NativeEntry], ports: dict[str, int]) -> list[str]:
    """Bound named documents and validate their catalog references without storage."""
    from app.core_configs_catalog.domain.anti_dpi import is_managed_automatic_rule
    from app.core_configs_catalog.domain.dns import validate_dns_references
    from app.core_configs_catalog.domain.paths import validate_paths
    from app.core_configs_catalog.domain.policies import validate_policies

    listeners = validate_entry_shapes(entries, ports, modern=True)
    validate_rule_bindings(entries, is_managed_automatic_rule)
    validate_dns_references(entries)
    validate_policies(entries)
    validate_paths(entries)
    _check_profile_references(entries)
    return listeners


class BlazeNativeEditorInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: Annotated[int, Field(strict=True, ge=1, le=BLAZE_MAX_GENERATION)]
    expected_revision: Annotated[int, Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)]
    entries: list[NativeEntry] = Field(max_length=32)
    publications: list[XHTTPPublication] = Field(default_factory=list, max_length=16)

    @model_validator(mode="after")
    def bounded_native_json(self):
        # The Node independently validates nested BlazeCore types/rules and
        # performs native binary preflight before CAS reload.
        validate_native_entries(self.entries, {})
        validate_xhttp_publications(self.entries, self.publications)
        return self


class BlazeDocumentEditorInput(BlazeNativeEditorInput):
    """Internal, generation-pinned assignment depending on a verified document plan."""

    @model_validator(mode="after")
    def bounded_native_json(self):
        validate_document_entries(self.entries, {})
        validate_xhttp_publications(self.entries, self.publications)
        return self


def decode_native_entries(ciphertext: str | None) -> list[NativeEntry]:
    if ciphertext is None:
        return []
    try:
        data = json.loads(decrypt_private_key(ciphertext))
        validate_native_entries(data, {})
        return data
    except (TypeError, ValueError, KeyError):
        raise ValueError("Protected native configuration is unavailable") from None
