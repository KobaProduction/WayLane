"""BlazeCore's bounded grant projection and credential identity rules; no I/O."""

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

MAX_GRANTS = 1024
LEASE_SECONDS = 90


@dataclass(frozen=True)
class GrantCandidate:
    subject: UUID
    settings: dict = field(repr=False)
    expire: datetime | None


def blaze_credentials(subject: UUID, settings: dict, protocols: set[str]) -> dict | None:
    """The same normalized credential set is used for admission and export."""
    try:
        key = UUID(str(settings["vless"]["id"]))
    except (ValueError, KeyError, TypeError, AttributeError):
        return None
    if key.version != 4 or subject.version != 4 or key == subject:
        return None
    grant = {"subscription_uuid": str(subject), "credential_uuid": str(key)}
    extras = []
    if "vmess" in protocols:
        try:
            vmess = UUID(str(settings["vmess"]["id"]))
        except (ValueError, KeyError, TypeError, AttributeError):
            vmess = None
        if vmess is not None and vmess.version == 4 and vmess != subject:
            extras.append({"protocol": "vmess", "uuid": str(vmess)})
    if "trojan" in protocols:
        trojan = settings.get("trojan")
        password = trojan.get("password") if isinstance(trojan, dict) else None
        if isinstance(password, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", password) and password != str(subject):
            extras.append({"protocol": "trojan", "password": password})
    if extras:
        grant["credentials"] = extras
    return grant


def grant_projection(rows: list[GrantCandidate], now: datetime, protocols: set[str] | None) -> list[dict]:
    # Do not silently truncate an eligible set or choose one of two colliding
    # credentials. A bad group is denied until its configuration is corrected.
    if len(rows) > MAX_GRANTS:
        return []
    grants, seen = [], set()
    extra_seen: set[tuple[str, str]] = set()
    vmess_count = 0
    protocols = protocols or set()
    for candidate in rows:
        subject, settings, expire = candidate.subject, candidate.settings, candidate.expire
        grant = blaze_credentials(subject, settings, protocols)
        if grant is None:
            continue
        key = grant["credential_uuid"]
        if key in seen:
            return []
        seen.add(key)
        end = now + timedelta(seconds=LEASE_SECONDS)
        if expire is not None:
            if expire.tzinfo is None:
                expire = expire.replace(tzinfo=UTC)
            end = min(end, expire)
        if int(end.timestamp()) <= int(now.timestamp()):
            continue
        grant["expires_at"] = str(int(end.timestamp()))
        for credential in grant.get("credentials", []):
            protocol = credential["protocol"]
            identity = (protocol, credential.get("uuid") or credential.get("password"))
            if identity in extra_seen:
                return []
            extra_seen.add(identity)
            if protocol == "vmess":
                vmess_count += 1
                if vmess_count > 256:
                    return []
        grants.append(grant)
    return grants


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
