"""Framework-independent versioning for one native document edit."""

from collections.abc import Callable
from dataclasses import dataclass, field

type NativeEntries = list[dict]
type FieldChange = Callable[[NativeEntries], NativeEntries]


@dataclass(frozen=True)
class FieldRevision[Snapshot]:
    id: str
    revision: int
    snapshot: Snapshot = field(repr=False)


class FieldConflict(ValueError):
    """The saved document disappeared or was changed by another editor."""
