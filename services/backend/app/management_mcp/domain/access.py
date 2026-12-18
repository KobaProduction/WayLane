"""MCP grants are exact; a transport scope never grants a data resource."""

from dataclasses import dataclass
from typing import Literal, get_args
from uuid import UUID

ACTIONS = frozenset({"read", "diagnose", "stage"})
RESOURCES = frozenset({"core", "node", "subscription"})


ToolFailure = Literal["stage_conflict", "not_found", "invalid_arguments", "not_available", "validation_failed"]


class ToolRejected(ValueError):
    """Expected, safely translatable application rejection."""

    def __init__(self, code: ToolFailure):
        self.code = code if code in get_args(ToolFailure) else "not_available"
        super().__init__(self.code)


class AccessDenied(PermissionError):
    """The operation is not present in the caller's exact resource grants."""


def canonical_uuid(value: str) -> bool:
    if len(value) != 36:
        return False
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def canonical_core(value: str) -> bool:
    engine, _, key = value.partition(":")
    if engine == "xray":
        return key.isascii() and key.isdecimal() and len(key) <= 19 and key[0] != "0" and int(key) < 2**63
    return engine == "blazecore" and canonical_uuid(key)


def valid_target(action: str, resource: str, key: str) -> bool:
    if action not in ACTIONS or resource not in RESOURCES:
        return False
    return canonical_core(key) if resource == "core" else canonical_uuid(key)


@dataclass(frozen=True, slots=True)
class Principal:
    issuer: str
    subject: str
    client_id: str
    scopes: frozenset[str]

    def allows(self, action: str, resource: str, key: str) -> bool:
        return valid_target(action, resource, key) and f"waylane:{action}:{resource}:{key}" in self.scopes

    def resource_keys(self, action: str, resource: str) -> frozenset[str]:
        prefix = f"waylane:{action}:{resource}:"
        keys = (scope.removeprefix(prefix) for scope in self.scopes if scope.startswith(prefix))
        return frozenset(key for key in keys if valid_target(action, resource, key))

    def require(self, action: str, resource: str, key: str) -> None:
        if not self.allows(action, resource, key):
            raise AccessDenied("This operation is not granted for the specified resource")
