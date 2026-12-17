"""Credential preference, scope and write-only rules for Node OCI settings."""

from dataclasses import dataclass, field


class NodeMissing(ValueError):
    """The selected node does not exist."""


class RegistryConflict(ValueError):
    """An active update or local limit prevents the change."""


class InvalidRegistry(ValueError):
    """The requested credentials or default repository cannot be used."""


@dataclass(frozen=True)
class Credentials:
    username: str | None
    encrypted: str | None = field(repr=False)


@dataclass(frozen=True)
class Registry:
    repository: str
    username: str | None
    has_secret: bool


@dataclass(frozen=True)
class Change:
    node: str
    repository: str
    username: str
    password: str | None = field(repr=False)
    make_default: bool


def select_secret(change: Change, existing: Credentials | None, protect):
    if change.password is None:
        if existing and change.username != (existing.username or ""):
            raise InvalidRegistry("Changing a registry username requires a replacement password")
        encrypted = existing.encrypted if existing else None
    elif change.password:
        if not change.username:
            raise InvalidRegistry("Registry password requires a username")
        encrypted = protect(change.password)
    else:
        encrypted = None
    if bool(change.username) != bool(encrypted):
        raise InvalidRegistry("Provide both username and password or neither")
    return Credentials(change.username or None, encrypted)


def registry_view(registry: Registry, preferred: str, official: str, shared: str | None):
    inheritance = registry.repository == official and shared is not None
    encrypted = registry.has_secret
    username = registry.username if encrypted else shared if inheritance else registry.username or ""
    return {"repository": registry.repository, "username": username, "has_credentials": encrypted or inheritance,
            "credential_scope": "node" if encrypted else "shared" if inheritance else "none",
            "official": registry.repository == official, "is_default": registry.repository == preferred}



def safe_registry_text(value: str) -> bool:
    return all(separator not in value for separator in ("\r", "\n", "\0"))


def credential_delivery_scope(repository: str, official: str, *, configured: bool, local_secret: bool) -> str:
    if not configured and repository != official:
        raise InvalidRegistry("Registry is no longer configured for this Node")
    return "shared" if repository == official and not local_secret else "node"
