class CoreEditConflict(ValueError):
    """The edit would invalidate an existing assignment or reference."""


class CorePresetProjectionRejected(ValueError):
    """The editable configuration cannot preserve its protected preset fields."""
