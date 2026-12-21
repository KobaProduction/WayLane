"""BlazeCore's bounded grant projection and credential identity rules; no I/O."""

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import UUID

BLAZE_ACCESS_CAPABILITY = "blazecore.access.v1"
MAX_GRANTS = 1024
LEASE_SECONDS = 90


@dataclass(frozen=True)
class GrantCandidate:
    subject: UUID
    settings: dict = field(repr=False)
    expire: datetime | None


def _uuid_credential(settings: dict, protocol: str) -> UUID | None:
    try:
        return UUID(str(settings[protocol]["id"]))
    except (ValueError, KeyError, TypeError, AttributeError):
        return None


def _trojan_credential(settings: dict, subject: UUID) -> dict | None:
    trojan = settings.get("trojan")
    password = trojan.get("password") if isinstance(trojan, dict) else None
    if isinstance(password, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", password) and password != str(subject):
        return {"protocol": "trojan", "password": password}
    return None


def blaze_credentials(subject: UUID, settings: dict, protocols: set[str]) -> dict | None:
    """The same normalized credential set is used for admission and export."""
    key = _uuid_credential(settings, "vless")
    if key is None or key.version != 4 or subject.version != 4 or key == subject:
        return None
    grant = {"subscription_uuid": str(subject), "credential_uuid": str(key)}
    extras = []
    vmess = _uuid_credential(settings, "vmess") if "vmess" in protocols else None
    if vmess is not None and vmess.version == 4 and vmess != subject:
        extras.append({"protocol": "vmess", "uuid": str(vmess)})
    trojan = _trojan_credential(settings, subject) if "trojan" in protocols else None
    if trojan is not None:
        extras.append(trojan)
    if extras:
        grant["credentials"] = extras
    return grant


def lease_expiry(now: datetime, expire: datetime | None) -> int | None:
    end = now + timedelta(seconds=LEASE_SECONDS)
    if expire is not None:
        if expire.tzinfo is None:
            expire = expire.replace(tzinfo=UTC)
        end = min(end, expire)
    seconds = int(end.timestamp())
    return seconds if seconds > int(now.timestamp()) else None


@dataclass(frozen=True)
class GrantProjection:
    grants: list[dict] = field(repr=False)
    failure: Literal["capacity", "credential_collision", "extra_credential_limits"] | None = None

    @property
    def complete(self) -> bool:
        return self.failure is None


class _ExtraCredentialLimits:
    def __init__(self) -> None:
        self.seen: set[tuple[str, str]] = set()
        self.vmess = 0

    def accept(self, credentials: list[dict]) -> bool:
        for credential in credentials:
            protocol = credential["protocol"]
            identity = (protocol, credential.get("uuid") or credential.get("password"))
            if identity in self.seen:
                return False
            self.seen.add(identity)
            if protocol == "vmess":
                self.vmess += 1
                if self.vmess > 256:
                    return False
        return True


def checked_grant_projection(rows: list[GrantCandidate], now: datetime, protocols: set[str] | None) -> GrantProjection:
    # No truncation or arbitrary choice between colliding grants.
    if len(rows) > MAX_GRANTS:
        return GrantProjection([], "capacity")
    grants, seen, extra = [], set(), _ExtraCredentialLimits()
    protocols = protocols or set()
    for candidate in rows:
        grant = blaze_credentials(candidate.subject, candidate.settings, protocols)
        if grant is None:
            continue
        key = grant["credential_uuid"]
        if key in seen:
            return GrantProjection([], "credential_collision")
        seen.add(key)
        expiry = lease_expiry(now, candidate.expire)
        if expiry is None:
            continue
        if not extra.accept(grant.get("credentials", [])):
            return GrantProjection([], "extra_credential_limits")
        grants.append({**grant, "expires_at": str(expiry)})
    return GrantProjection(grants)


def grant_projection(rows: list[GrantCandidate], now: datetime, protocols: set[str] | None) -> list[dict]:
    return checked_grant_projection(rows, now, protocols).grants


def confirmed_grant(row: Mapping[str, Any], subject: UUID, now: datetime, *,
                    required: frozenset[str], exact_counter: Callable[[str], str],
                    digest: Callable[[dict], str]) -> dict | None:
    """Only reconstruct private credentials after current capability and expiry proof."""
    if not required <= set(row["capabilities"] or []):
        return None
    try:
        if int(exact_counter(row["lease_expires_at"])) <= int(now.timestamp()):
            return None
    except (ValueError, TypeError):
        return None
    grant = blaze_credentials(subject, row["proxy_settings"], set(row["ports"] or {}))
    if grant is None or digest(grant) != row["confirmed_credential_digest"]:
        return None
    return grant
