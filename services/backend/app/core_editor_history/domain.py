"""Versioned Core editor identities and restore failures."""

from dataclasses import dataclass, field
from typing import Literal

type Engine = Literal["xray", "blazecore"]


@dataclass(frozen=True)
class HistoryDocument:
    engine: Engine
    identifier: str

    def key(self) -> str:
        # The archive key uses the submitted identifier before any target parsing.
        return f"{self.engine}:{self.identifier}"


@dataclass(frozen=True)
class ActiveBlaze[Payload]:
    revision: int
    recorded: Payload = field(repr=False)


class RevisionUnavailable(Exception):
    """The selected immutable archive does not exist."""


class RestoreConflict(Exception):
    """The current target cannot accept the selected restore."""
