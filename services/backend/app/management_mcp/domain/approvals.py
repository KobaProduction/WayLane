"""One typed saved-editor action; this fingerprint confers no permission."""

import hashlib
import hmac
import json
from dataclasses import asdict, dataclass
from typing import Literal
from uuid import UUID

from .changes import GraceValue

Decision = Literal["approve", "decline"]
State = Literal["pending", "applied", "declined", "stale", "expired"]
ACTIVE_REVIEW_LIMIT = 64
RETAINED_CONFIG_LIMIT = 2048
RETAINED_ACTOR_LIMIT = 512


@dataclass(frozen=True)
class ReviewCapacity:
    config_id: UUID
    active: int
    retained: int

    def owner_view(self) -> dict[str, int | str]:
        return {
            "config_id": str(self.config_id), "active": self.active, "active_limit": ACTIVE_REVIEW_LIMIT,
            "retained": self.retained, "retained_limit": RETAINED_CONFIG_LIMIT,
            "actor_retained_limit": RETAINED_ACTOR_LIMIT,
        }


def identity_tag(*parts: str) -> str:
    return hashlib.sha256(json.dumps(parts, separators=(",", ":"), ensure_ascii=True).encode()).hexdigest()


class ReviewConflict(ValueError):
    """The proposal does not match the displayed, still pending review."""


@dataclass(frozen=True)
class Review:
    id: UUID
    actor: str
    config_id: UUID
    revision: int
    current: GraceValue
    proposed: GraceValue
    expires: int

    def fingerprint(self) -> str:
        # Structured, versioned and identity-bound: no source material goes into this digest.
        return identity_tag(
            "saved-blazecore-grace-v1", str(self.id), self.actor, str(self.config_id), str(self.revision),
            self.current.mode, str(self.current.seconds), self.proposed.mode, str(self.proposed.seconds), str(self.expires),
        )

    def matches(self, fingerprint: str) -> bool:
        return hmac.compare_digest(self.fingerprint(), fingerprint)

    def view(self, state: State, revision: int | None = None) -> dict:
        return {
            "proposal_id": str(self.id), "state": state, "config_id": str(self.config_id), "expected_revision": self.revision,
            "actor_tag": self.actor, "field": "reload_grace_secs", "current": asdict(self.current),
            "proposed": asdict(self.proposed), "expires_at_unix": self.expires, "review_fingerprint": self.fingerprint(),
            "persisted": True, "applied": state == "applied", "approval_granted": state == "applied",
            "applied_revision": revision, "runtime_changed": False,
        }


@dataclass(frozen=True)
class Receipt:
    review: Review
    state: State
    revision: int | None = None

    def view(self, now: int) -> dict:
        state = "expired" if self.state == "pending" and self.review.expires <= now else self.state
        return self.review.view(state, self.revision)
