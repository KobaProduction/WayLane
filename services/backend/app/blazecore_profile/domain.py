"""Profile capability, public values, and DNS/TLS identity policy."""

import re

BLAZE_PROFILE_CAPABILITY = "blazecore.profile.v1"
BLAZE_SWAP_CAPABILITY = "blazecore.swap.v1"
PROFILE_PROTOCOLS = ("vless", "vmess", "trojan")
PROFILE_ERRORS = frozenset({"invalid_profile", "stale_profile", "profile_conflict", "profile_unavailable",
                            "profile_preflight", "profile_rejected", "profile_uncertain",
                            "profile_recovery_required", "profile_restart_required"})
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def valid_host(host: str) -> bool:
    parts = host.split(".")
    return (len(host) <= 253 and len(parts) >= 2 and not parts[-1].isdigit()
            and all(_HOST_LABEL.fullmatch(part) for part in parts))


def dns_san_matches(host: str, presented: str) -> bool:
    name = presented.lower()
    return name == host or (name.startswith("*.") and host.count(".") == name.count(".")
                            and host.endswith(name[1:]))
