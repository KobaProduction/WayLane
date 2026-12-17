"""Validation of a bounded account-set change in one existing inbound."""

import copy
import json
from uuid import UUID


def _target_inbound(config: dict, tag: str) -> dict:
    match config.get("inbounds"):
        case list() as entries:
            matches = [entry for entry in entries if isinstance(entry, dict) and entry.get("tag") == tag]
        case _:
            raise ValueError("Xray inbounds must be a list")
    if len(matches) != 1:
        raise ValueError("Exactly one matching inbound tag required")
    return matches[0]


def _socks_identity(account: dict) -> str:
    username = account.get("user")
    if not isinstance(username, str) or not username or len(username) > 128:
        raise ValueError("SOCKS account needs a valid user")
    password = account.get("pass")
    if not isinstance(password, str) or not password or len(password) > 256:
        raise ValueError("SOCKS account needs a password")
    return username


def _uuid_identity(account: dict, protocol: str) -> str:
    try:
        key = str(UUID(account.get("id")))
    except (ValueError, TypeError, AttributeError) as exc:
        raise ValueError("Xray client needs valid UUID id") from exc
    if protocol == "vless" and not isinstance(account.get("email"), str):
        raise ValueError("VLESS client needs email identity")
    return key


def _trojan_identity(account: dict):
    password = account.get("password")
    if not isinstance(password, str) or not password or len(password) > 256:
        raise ValueError("Trojan client needs password")
    return account.get("email") or password


def _account_identity(account: dict, protocol: str):
    match account:
        case dict() if protocol == "socks":
            return _socks_identity(account)
        case dict() if protocol in {"vless", "vmess"}:
            return _uuid_identity(account, protocol)
        case dict():
            return _trojan_identity(account)
        case _:
            raise ValueError("Each user must be an object")


def _validate_accounts(users: list[dict], protocol: str) -> None:
    identifiers = set()
    for account in users:
        key = _account_identity(account, protocol)
        if key in identifiers:
            raise ValueError("Duplicate inbound user identity")
        identifiers.add(key)


def replace_inbound_users(config: dict, tag: str, users: list[dict]) -> dict:
    if not tag or len(tag) > 128 or len(users) > 1024:
        raise ValueError("Invalid inbound or number of users")
    result = copy.deepcopy(config)
    inbound = _target_inbound(result, tag)
    match inbound.get("settings"):
        case dict() as settings:
            pass
        case _:
            raise ValueError("Xray inbound settings must be an object")
    protocol = inbound.get("protocol")
    if protocol not in {"socks", "vless", "vmess", "trojan"}:
        raise ValueError("Unsupported inbound user protocol; no change scheduled")
    _validate_accounts(users, protocol)
    settings["accounts" if protocol == "socks" else "clients"] = copy.deepcopy(users)
    if len(json.dumps(result, ensure_ascii=False)) > 512_000:
        raise ValueError("Updated Xray configuration exceeds 500 KiB")
    return result
