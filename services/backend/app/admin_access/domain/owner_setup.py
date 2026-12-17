"""Public owner provisioning outcomes; one-time keys/passwords are not included."""
from enum import Enum
from typing import Literal

type OwnerAction = Literal["create_owner", "reset_owner", "delete_owner", "upgrade_owner"]


class SetupOutcome(Enum):
    CONFLICT = "conflict"
    NOT_FOUND = "not_found"
    INVALID = "invalid"


class SetupFailure(Exception):
    def __init__(self, outcome: SetupOutcome, detail: str):
        self.outcome = outcome
        super().__init__(detail)
