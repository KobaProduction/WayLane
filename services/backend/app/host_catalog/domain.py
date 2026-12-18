from collections.abc import Sequence
from dataclasses import dataclass, field
from enum import StrEnum


@dataclass(frozen=True, slots=True)
class HostEntry:
    id: int
    remark: str
    download_host_id: int | None


@dataclass(frozen=True, slots=True)
class HostDraft[Payload]:
    id: int | None
    inbound_tag: str | None
    template_id: int | None
    download_host_id: int | None
    persistence: Payload = field(repr=False)


class HostEditRejected(Exception):
    """The host cannot be saved with the requested configuration."""


@dataclass(frozen=True, slots=True)
class HostRenderCandidate:
    inbound_tag: str | None
    is_disabled: bool


@dataclass(frozen=True, slots=True)
class PreparedHostConfig[ConfigT]:
    config: ConfigT


class HostConfigPreparationFailed(Exception):
    """The runtime adapter could not render the primary host."""


class HostTemplateMissing(Exception):
    """The selected subscription template does not exist."""


class DownloadHostMissing(Exception):
    """The requested download host does not exist."""


class HostChange(StrEnum):
    CREATED = "created"
    MODIFIED = "modified"
    BATCH_MODIFIED = "batch_modified"
    REMOVED = "removed"
    DISABLED = "disabled"
    ENABLED = "enabled"


@dataclass(frozen=True, slots=True)
class HostEnabledState:
    id: int
    is_disabled: bool


@dataclass(frozen=True, slots=True)
class HostBalancerDraft:
    name: str
    host_ids: tuple[int, ...]
    strategy: str
    probe_interval: int
    hide_members: bool
    is_disabled: bool


@dataclass(frozen=True, slots=True)
class HostBalancerDetails:
    id: int
    draft: HostBalancerDraft


class HostBalancerMembersMissing(Exception):
    """The selected balancer references a host that does not exist."""


class HostBalancerMissing(Exception):
    """The requested host balancer no longer exists."""


class HostBalancerConflict(Exception):
    """The database rejected the balancer write."""


def normalize_balancer_name(name: str, host_ids: Sequence[int]) -> str:
    name = name.strip()
    if not name:
        raise ValueError("Name cannot be blank")
    if any(host_id <= 0 for host_id in host_ids):
        raise ValueError("Host IDs must be positive")
    if len(set(host_ids)) != len(host_ids):
        raise ValueError("Host IDs must be unique")
    return name


class EmptyHostSelection(Exception):
    """No hosts were selected for deletion."""


class HostMissing(Exception):
    """At least one selected host does not exist."""


class HostStillReferenced(Exception):
    """Removing a selected host would leave a broken reference."""


def download_dependents(hosts: list[HostEntry], deleted_ids: set[int]) -> list[HostEntry]:
    return [host for host in hosts if host.id not in deleted_ids and host.download_host_id in deleted_ids]


class HostOrderConflict(Exception):
    """The visible host order changed while the operator was preparing an edit."""
