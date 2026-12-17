"""Automatic local review can revoke access, but never activate a commercial plan."""


def can_persist_automatic_status(status: str) -> bool:
    return status in {"expired", "limited"}
