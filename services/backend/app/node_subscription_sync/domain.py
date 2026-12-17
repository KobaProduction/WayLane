"""Reconcile generation and explicit runtime action rules, without persistence or credentials."""

from dataclasses import dataclass

EXPLICIT_RUNTIME_ACTIONS = frozenset({"deploy", "update", "restart"})


class ReconcileConflict(ValueError):
    """The eligible batch is unbounded or its generation is no longer current."""


@dataclass(frozen=True)
class Target:
    node: str
    generation: int
    applied_generation: int
    status: str
    action: str

    def next_action(self) -> str:
        if self.explicit_runtime_pending():
            return self.action
        return "reconfigure" if self.applied_generation > 0 else "deploy"

    def explicit_runtime_pending(self) -> bool:
        return self.status == "pending" and self.action in EXPLICIT_RUNTIME_ACTIONS
