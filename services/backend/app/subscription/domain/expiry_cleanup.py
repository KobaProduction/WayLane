"""Expiry grace for the automatic scheduler, separate from explicit admin cleanup."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import UUID


@dataclass(frozen=True)
class ExpiryCandidate:
    subscription_uuid: UUID
    last_status_change: datetime | None
    effective_grace_days: int

    def deadline(self) -> datetime | None:
        if self.effective_grace_days < 0:
            return None
        # A pre-existing null timestamp aborts selection before any row is deleted.
        changed = cast(datetime, self.last_status_change)
        return changed.replace(tzinfo=UTC) + timedelta(days=self.effective_grace_days)
