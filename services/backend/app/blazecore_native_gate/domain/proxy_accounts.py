"""Password authentication for local proxy listeners, separate from upstream credentials."""

PROXY_KINDS = frozenset({"socks", "mixed", "http", "socks5"})


def _credential(value: object) -> str:
    if not isinstance(value, str) or not 1 <= len(value.encode()) <= 255:
        raise ValueError("Proxy credentials require 1–255 UTF-8 bytes")
    return value


def validate_accounts(users: list[dict]) -> None:
    if not isinstance(users, list) or not users:
        raise ValueError("At least one proxy account is required")
    names = set()
    for user in users:
        if not isinstance(user, dict) or set(user) != {"username", "password"}:
            raise ValueError("Expected proxy username and password")
        name = _credential(user["username"])
        _credential(user["password"])
        if name in names:
            raise ValueError("Duplicate proxy username")
        names.add(name)


def _single_pair(protocol: dict) -> None:
    name = _credential(protocol.get("username"))
    if protocol["type"] in {"mixed", "http"} and ":" in name:
        raise ValueError("HTTP proxy usernames cannot contain a colon")
    _credential(protocol.get("password"))


def validate_proxy_auth(protocol: dict, *, allow_list: bool) -> None:
    if not isinstance(protocol.get("type"), str) or protocol["type"] not in PROXY_KINDS:
        return
    if "managed_users" in protocol:
        raise ValueError("Managed proxy grants require a dedicated access directory")
    if "accounts" in protocol:
        raise ValueError("Xray accounts cannot be passed to BlazeCore")
    if "users" in protocol:
        if not allow_list:
            raise ValueError("BlazeCore cannot enforce multiple proxy accounts on this listener")
        if "username" in protocol or "password" in protocol:
            raise ValueError("Choose one proxy authentication format")
        validate_accounts(protocol["users"])
        if protocol["type"] in {"mixed", "http"} and any(":" in row["username"] for row in protocol["users"]):
            raise ValueError("HTTP proxy usernames cannot contain a colon")
    else:
        _single_pair(protocol)


def proxy_requirements(value: object, *, modern: bool = True) -> dict[str, int]:
    """Bind the required runtime evidence to the exact candidate, including nested listeners."""
    required = {}
    if isinstance(value, dict):
        if {"users", "accounts", "managed_users"} & value.keys():
            validate_proxy_auth(value, allow_list=modern)
            if "users" in value and isinstance(value.get("type"), str) and value["type"] in PROXY_KINDS:
                required["proxy_users"] = 1
        value = list(value.values())
    if isinstance(value, list):
        for item in value:
            required.update(proxy_requirements(item, modern=modern))
    return required
