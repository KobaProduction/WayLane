"""Framework-independent TLS preset data and failure reasons."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

Failure = Literal["absent", "invalid_pair", "conflict", "invalid_token"]


class ManagementError(Exception):
    def __init__(self, kind: Failure, detail: str):
        super().__init__(detail)
        self.kind = kind


@dataclass(frozen=True)
class CertificateMaterial:
    certificate: str
    private_key: str = field(repr=False)


@dataclass(frozen=True)
class ProtectedCertificate:
    certificate_pem: str
    encrypted_private_key: str = field(repr=False)
    fingerprint_sha256: str
    subject: str
    not_after: datetime

    def public_values(self) -> dict[str, object]:
        return {
            "certificate_pem": self.certificate_pem,
            "fingerprint_sha256": self.fingerprint_sha256,
            "subject": self.subject,
            "not_after": self.not_after,
        }


@dataclass(frozen=True)
class PresetControlState:
    revision: int
    webhook_digest: str | None = field(repr=False)


@dataclass(frozen=True)
class RotationResult:
    revision: int
    agent_count: int
    dependent_block_count: int
    bound_agent_count: int
    deferred_agent_count: int


def public_summary(row: Mapping[str, object]) -> dict[str, object]:
    return {
        key: row[key]
        for key in (
            "id", "name", "certificate_pem", "fingerprint_sha256",
            "subject", "not_after", "revision", "updated_at",
        )
    }


def bearer_value(authorization: str | None) -> str:
    return authorization.removeprefix("Bearer ") if authorization and authorization.startswith("Bearer ") else ""
