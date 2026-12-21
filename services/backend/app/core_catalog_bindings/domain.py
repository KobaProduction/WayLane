"""Preset placement identities and public preview rules."""

from collections.abc import Callable, Set as AbstractSet
from dataclasses import dataclass, field
from typing import Literal, NotRequired, TypedDict


class BindingConflict(ValueError):
    """Saved revisions or ownership conditions no longer match."""


@dataclass(frozen=True)
class AttachRequest:
    config_id: str
    config_revision: int
    block_id: str
    block_revision: int
    insertion_mode: str
    pointer: str | None


@dataclass(frozen=True)
class SavedDocument[Recorded]:
    revision: int
    recorded: Recorded = field(repr=False)


@dataclass(frozen=True)
class AttachedBinding[Binding]:
    block_id: str
    pointer: str | None
    private: Binding = field(repr=False)


@dataclass(frozen=True)
class ExpandedBlock[Material]:
    kind: str
    name: str
    engine: str
    revision: int
    material: Material = field(repr=False)


@dataclass(frozen=True)
class Placement:
    mode: str
    pointer: str | None
    identity: str | None = field(repr=False)


def check_unique_target[Binding](
    bindings: list[AttachedBinding[Binding]], block_id: str, pointer: str | None,
) -> None:
    if any(item.block_id == block_id for item in bindings):
        raise BindingConflict("Preset is already attached to this Core")
    if pointer is not None and any(item.pointer == pointer for item in bindings):
        raise BindingConflict("Target already contains a protected preset overlay")


type CandidateOverlayBlocker = Literal["already_bound", "engine_mismatch", "unsupported_target"]
type CandidateAppendBlocker = Literal["already_bound", "engine_mismatch", "unsupported_kind"]


class PublicBinding(TypedDict):
    block_id: str
    name: str
    kind: str
    engine: str
    pinned_revision: int | None
    current_revision: int
    stale: bool
    insertion_mode: str
    target_pointer: str | None


class PublicCandidate(TypedDict):
    id: str
    name: str
    kind: str
    engine: str
    revision: int
    value_shape: str
    compatible: bool
    overlay_compatible: bool
    overlay_reason: CandidateOverlayBlocker | None
    reason: CandidateAppendBlocker | None
    required_slot: NotRequired[str]
    required_mode: NotRequired[str]


type PresetTargetKind = Literal["listener", "egress", "pem"]
type PresetValueShape = Literal["string", "boolean", "number", "object", "array", "null"]


class PresetTargetSlot(TypedDict):
    pointer: str
    field: str
    shape: PresetValueShape
    path_name: str | None
    hop_index: int | None
    peer_index: NotRequired[int]
    target_index: NotRequired[int]
    target_kind: NotRequired[Literal["tls", "reality"]]
    portable_only: NotRequired[bool]


class PresetTarget(TypedDict):
    index: int
    pointer: str
    name: str
    kind: PresetTargetKind
    slots: list[PresetTargetSlot]


class BindingWorkspace(TypedDict):
    config_id: str
    revision: int
    targets: list[PresetTarget]
    bindings: list[PublicBinding]
    candidates: list[PublicCandidate]


@dataclass(frozen=True)
class BindingListing:
    block_id: str
    name: str
    kind: str
    engine: str
    pinned_revision: int | None
    current_revision: int
    mode: str
    pointer: str | None

    def public(self) -> PublicBinding:
        return {
            "block_id": self.block_id, "name": self.name, "kind": self.kind, "engine": self.engine,
            "pinned_revision": self.pinned_revision, "current_revision": self.current_revision,
            "stale": self.pinned_revision is not None and self.pinned_revision != self.current_revision,
            "insertion_mode": self.mode, "target_pointer": self.pointer,
        }


@dataclass(frozen=True)
class CandidateListing:
    id: str
    name: str
    kind: str
    engine: str
    revision: int
    value_shape: Callable[[], str] = field(repr=False)
    placement: tuple[str, str] | None = None

    def public(self, attached_ids: AbstractSet[str], kinds: AbstractSet[str], *, slot_fields: AbstractSet[str]) -> PublicCandidate:
        bound = self.id in attached_ids
        native_engine = self.engine in {"any", "blazecore"}
        overlay_engine = native_engine or (self.engine == "wg" and any(field.startswith("wg.") for field in slot_fields))
        append_kind = self.kind in kinds
        overlay_reason = self.overlay_blocker(bound, overlay_engine, slot_fields)
        return {
            "id": self.id, "name": self.name, "kind": self.kind, "engine": self.engine, "revision": self.revision,
            "value_shape": self.value_shape(), "compatible": native_engine and append_kind and not bound,
            "overlay_compatible": overlay_reason is None, "overlay_reason": overlay_reason,
            **({"required_slot": self.placement[0], "required_mode": self.placement[1]} if self.placement else {}),
            "reason": ("already_bound" if bound else "engine_mismatch" if not native_engine
                       else "unsupported_kind" if not append_kind else None),
        }


    def overlay_blocker(self, bound: bool, supported: bool, slot_fields: AbstractSet[str]) -> CandidateOverlayBlocker | None:
        if bound:
            return "already_bound"
        if not supported:
            return "engine_mismatch"
        if self.placement and self.placement[0] not in slot_fields:
            return "unsupported_target"
        return None


@dataclass(frozen=True)
class DraftBindingPlan[Binding]:
    workspace: BindingWorkspace
    preview: dict | None
    normalized: list[dict]
    retained: list[AttachedBinding[Binding]] = field(repr=False)
    compiled: list[dict] | None = field(default=None, repr=False)


class BoundReference(TypedDict):
    block_id: str
    pinned_revision: int | None
    insertion_mode: str
    target_pointer: str | None
    target_identity: str | None


@dataclass(frozen=True)
class ProtectedPart[Material]:
    kind: str
    material: Material = field(repr=False)


@dataclass(frozen=True)
class ProtectedPlacement[Material]:
    pointer: str
    mode: str
    material: Material = field(repr=False)
    kind: str = ""


type StagedCompilationPart[Material] = tuple[str, Material, str, str | None, str | None]


@dataclass(frozen=True)
class ProtectedAdmission:
    engine: Literal["wg", "blazecore"]
    requires_tls_pair: bool


def check_protected_revision(current: int, expected: int | None) -> None:
    if expected is not None and current != expected:
        raise BindingConflict("Preset block changed; reload its current revision")


def admit_protected_reference(
    engine: str, kind: str, *, append: bool, append_kinds: AbstractSet[str],
    has_wireguard_slot: Callable[[], bool],
) -> ProtectedAdmission:
    native_wg = engine == "wg"
    if (native_wg and (append or not has_wireguard_slot())
            or engine not in {"any", "blazecore", "wg"}
            or append and kind not in append_kinds):
        raise ValueError("Preset block engine or target is incompatible with BlazeCore")
    return ProtectedAdmission("wg" if native_wg else "blazecore", kind == "tls-pair")


def enforce_protected_tls_shape(keys: AbstractSet[object], text_fields: AbstractSet[str]) -> None:
    if keys != {"cert", "key"} or text_fields != {"cert", "key"}:
        raise ValueError("Protected TLS pair must contain certificate and private key")


def enforce_protected_tls_placement(
    kind: str, mode: str, pointer: str, supports_pair: Callable[[str], bool],
) -> None:
    if kind == "tls-pair":
        if mode != "merge" or not supports_pair(pointer):
            raise BindingConflict("TLS pair must merge into a supported existing native TLS target")
    elif any(f"/{segment}/" in pointer for segment in ("tls_targets", "sni_targets")):
        raise BindingConflict("Use a protected TLS pair block for native certificate targets")
