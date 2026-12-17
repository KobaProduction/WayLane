"""Revision rules for a verified Core entitlement change."""

from dataclasses import dataclass


@dataclass(frozen=True)
class EntitlementRevision:
    revision: int
    state: str


class EntitlementConflict(Exception):
    pass


def should_commit(current: EntitlementRevision, requested: EntitlementRevision) -> bool:
    if requested.revision < current.revision or (
        requested.revision == current.revision and requested.state != current.state
    ):
        raise EntitlementConflict
    return requested.revision > current.revision
