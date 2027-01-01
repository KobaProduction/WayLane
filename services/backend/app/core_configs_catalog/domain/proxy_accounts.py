"""Apply ordered account edits against the revision-checked proxy source."""


def proxy_accounts(protocol: dict) -> list[dict]:
    if "users" in protocol:
        return protocol["users"]
    if "username" in protocol and "password" in protocol:
        return [{"username": protocol["username"], "password": protocol["password"]}]
    return []


def _merge_credentials(original: dict, change: dict) -> dict:
    account = dict(original)
    for field in ("username", "password"):
        if change.get(field) is not None:
            account[field] = change[field]
    if not account.get("username") or not account.get("password"):
        raise ValueError("Both proxy credentials are required")
    return account


def _edited_accounts(previous: list[dict], changes: list[dict]) -> list[dict]:
    result = []
    used = set()
    for change in changes:
        source = change.get("source")
        if source is not None:
            if type(source) is not int or not 0 <= source < len(previous) or source in used:
                raise ValueError("Invalid proxy account reference")
            used.add(source)
        original = previous[source] if source is not None else {}
        result.append(_merge_credentials(original, change))
    if not result:
        raise ValueError("At least one proxy account is required")
    return result


def edit_proxy_accounts(protocol: dict, username: str | None, password: str | None, users: list[dict] | None) -> None:
    previous = proxy_accounts(protocol)
    if users is None:
        if username is None and password is None and previous:
            return
        if len(previous) > 1:
            raise ValueError("Select the proxy account to edit")
        users = [{"source": 0 if previous else None, "username": username, "password": password}]
    elif username is not None or password is not None:
        raise ValueError("Choose one proxy authentication format")
    accounts = _edited_accounts(previous, users)
    for key in ("username", "password", "users"):
        protocol.pop(key, None)
    if len(accounts) == 1:
        protocol.update(accounts[0])
    else:
        protocol["users"] = accounts
