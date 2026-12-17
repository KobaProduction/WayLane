class CoreDeletionProtected(Exception):
    """The protected default Core cannot be deleted."""


class CoreDeletionSelectionIncomplete(Exception):
    """The requested deletion contains a missing Core."""


class CoreStillAssigned(Exception):
    """The Core profile is still referenced by an autonomous Node."""
