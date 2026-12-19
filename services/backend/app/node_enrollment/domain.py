"""Identity and policy for node discovery. Framework-free and independent of database flag encoding."""

import hashlib
import hmac
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

RETIRED_AWG_CAPABILITIES = frozenset({"awg.protobuf.binary", "awg.peer.endpoint.v1"})


def active_capabilities(capabilities: list[str] | None) -> list[str]:
    return [value for value in (capabilities or ()) if value not in RETIRED_AWG_CAPABILITIES]


class UnknownInvitation(Exception):
    pass

class EmptyInvitationUpdate(Exception):
    pass

class UnknownRegistration(Exception):
    pass

class InvalidNodeCredential(Exception):
    pass


class NodeNotApproved(Exception):
    pass


class InvalidInvitation(Exception):
    pass

class IdentityConflict(Exception):
    pass

class RevokedRegistration(Exception):
    pass

class EnrollmentLimit(Exception):
    pass

class RegistrationCollision(Exception):
    pass

class CannotApproveRevoked(Exception):
    pass



def classic_placeholder(node: str) -> str:
    return f"node-{node}"


@dataclass(frozen=True)
class ClassicHostnameAdoption:
    expected_name: str
    replacement: str


def classic_hostname_adoption(node: str, hostname: str) -> ClassicHostnameAdoption | None:
    if hostname == "unknown-host":
        return None
    return ClassicHostnameAdoption(classic_placeholder(node), hostname)


def fingerprint(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def belongs_to_node(row, node: str, secret: str) -> bool:
    if row is None or (row["invitation_id"] is None and not secret.startswith(f"wl_node_{node}_")):
        return False
    return hmac.compare_digest(row["secret_hash"], fingerprint(secret))


def expiry(now: datetime, hours: int | None):
    return now + timedelta(hours=hours) if hours else None


@dataclass(frozen=True)
class Invitation:
    id: int
    enabled: bool
    expires_at: datetime | None
    auto_approve: bool

    def accepts(self, now: datetime) -> bool:
        deadline = self.expires_at
        if deadline is not None and deadline.tzinfo is None:
            deadline = deadline.replace(tzinfo=UTC)
        return self.enabled and (deadline is None or deadline > now)


@dataclass(frozen=True)
class RegisteredNode:
    invitation_id: int | None
    secret_hash: str
    status: str

    def enroll_again(self, invitation: Invitation, secret_hash: str) -> str:
        if self.invitation_id != invitation.id or not hmac.compare_digest(self.secret_hash, secret_hash):
            raise IdentityConflict("Identity already belongs to another registration")
        if self.status == "revoked":
            raise RevokedRegistration("Node revoked")
        return self.status
