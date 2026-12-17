"""Thin HTTP adapter for encrypted, named BlazeCore configuration documents."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog import application, repository
from app.core_configs_catalog.domain import configuration_name
from app.db.base import get_db
from app.models.admin import AdminDetails
from app.routers.authentication import require_permission

router = APIRouter(prefix="/api/core-configurations/blazecore", tags=["Core configurations"])


class CaptureInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_uuid: UUID
    name: str = Field(min_length=1, max_length=128)


class RenameInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    expected_revision: int = Field(strict=True, ge=1)


class NewConfigInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)


class NewLocalProxyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    name: str = Field(min_length=1, max_length=128)
    kind: Literal["mixed", "socks"]
    port: int = Field(strict=True, ge=1024, le=65535)
    username: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=1, max_length=255)


class UpdateLocalProxyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    username: str | None = Field(default=None, max_length=255)
    password: str | None = Field(default=None, max_length=255)
    port: int | None = Field(default=None, strict=True, ge=1024, le=65535)


class NewManagedXhttpInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    name: str = Field(min_length=1, max_length=128)
    bind_host: str = Field(min_length=7, max_length=15)
    port: int = Field(strict=True, ge=1024, le=65535)
    path: str = Field(min_length=1, max_length=256)


class UpdateManagedXhttpInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    bind_host: str = Field(min_length=7, max_length=15)
    port: int = Field(strict=True, ge=1024, le=65535)
    path: str = Field(min_length=1, max_length=256)


class AmneziaWGInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal["3.1"] = "3.1"
    s1: int = Field(strict=True, ge=0, le=1024)
    s2: int = Field(strict=True, ge=0, le=1024)
    h1: int = Field(strict=True, ge=1, le=2**32 - 1)
    h2: int = Field(strict=True, ge=1, le=2**32 - 1)
    h3: int = Field(strict=True, ge=1, le=2**32 - 1)
    h4: int = Field(strict=True, ge=1, le=2**32 - 1)


class WireguardUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    bind_host: str = Field(min_length=7, max_length=45)
    port: int = Field(strict=True, ge=1024, le=65535)
    mtu: int = Field(strict=True, ge=576, le=9000)
    amnezia: AmneziaWGInput | None


class WireguardCreateInput(WireguardUpdateInput):
    name: str = Field(min_length=1, max_length=128)
    private_key: str = Field(min_length=44, max_length=44)
    address: str = Field(min_length=3, max_length=64)
    peer_public_key: str = Field(min_length=44, max_length=44)
    peer_allowed_ip: str = Field(min_length=3, max_length=64)
    peer_pre_shared_key: str | None = Field(default=None, min_length=44, max_length=44)


class WireguardPeerAddInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    public_key: str = Field(min_length=44, max_length=44)
    allowed_ip: str = Field(min_length=3, max_length=64)
    pre_shared_key: str | None = Field(default=None, min_length=44, max_length=44)


class WireguardPeerEditInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    allowed_ip: str = Field(min_length=3, max_length=64)
    pre_shared_key: str | None = Field(default=None, min_length=44, max_length=44)
    clear_pre_shared_key: bool = Field(default=False, strict=True)


class NativeWireguardHopInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    protocol: Literal["wireguard"]
    endpoint: str = Field(min_length=3, max_length=265)
    private_key: str = Field(min_length=44, max_length=44)
    peer_public_key: str = Field(min_length=44, max_length=44)
    pre_shared_key: str | None = Field(default=None, min_length=44, max_length=44)
    address: str = Field(min_length=3, max_length=64)
    allowed_ip: str = Field(min_length=3, max_length=64)
    mtu: int = Field(default=1408, strict=True, ge=576, le=9000)
    keepalive: int = Field(default=25, strict=True, ge=0, le=600)
    amnezia: AmneziaWGInput | None = None


class NativeRealityHopInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    protocol: Literal["reality"]
    endpoint: str = Field(min_length=3, max_length=265)
    public_key: str = Field(min_length=43, max_length=43)
    sni: str = Field(min_length=4, max_length=253)
    user_id: UUID


NativeHopInput = Annotated[NativeWireguardHopInput | NativeRealityHopInput,
                           Field(discriminator="protocol")]


class EditorEgressGroupCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["egress_group_create"]
    name: str = Field(min_length=1, max_length=128)
    path_name: str = Field(min_length=1, max_length=128)
    hops: list[NativeHopInput] = Field(min_length=1, max_length=3)


class EditorEgressPathCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["egress_path_create"]
    group_name: str = Field(min_length=1, max_length=128)
    path_name: str = Field(min_length=1, max_length=128)
    hops: list[NativeHopInput] = Field(min_length=1, max_length=3)


class EditorEgressPathRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["egress_path_remove"]
    group_name: str = Field(min_length=1, max_length=128)
    path_name: str = Field(min_length=1, max_length=128)


class EditorEgressHopInsert(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["egress_hop_insert"]
    group_name: str = Field(min_length=1, max_length=128)
    path_name: str = Field(min_length=1, max_length=128)
    position: int = Field(strict=True, ge=0, le=3)
    hop: NativeHopInput


class EditorEgressHopPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["egress_hop_patch"]
    group_name: str = Field(min_length=1, max_length=128)
    path_name: str = Field(min_length=1, max_length=128)
    hop_index: int = Field(strict=True, ge=0, le=2)
    changes: NativeEgressHopPatchFields


class EditorEgressHopReorder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["egress_hop_reorder"]
    group_name: str = Field(min_length=1, max_length=128)
    path_name: str = Field(min_length=1, max_length=128)
    from_index: int = Field(strict=True, ge=0, le=2)
    to_index: int = Field(strict=True, ge=0, le=2)


class EditorEgressHopRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["egress_hop_remove"]
    group_name: str = Field(min_length=1, max_length=128)
    path_name: str = Field(min_length=1, max_length=128)
    hop_index: int = Field(strict=True, ge=0, le=2)


EditorEgressChange = Annotated[
    EditorEgressGroupCreate | EditorEgressPathCreate | EditorEgressPathRemove |
    EditorEgressHopInsert | EditorEgressHopPatch | EditorEgressHopReorder | EditorEgressHopRemove,
    Field(discriminator="operation"),
]


def _editor_egress_change_payload(item: EditorEgressChange) -> dict:
    if isinstance(item, (EditorEgressGroupCreate, EditorEgressPathCreate)):
        payload = item.model_dump(mode="python")
        payload["hops"] = [hop.model_dump(mode="json") for hop in item.hops]
        return payload
    if isinstance(item, EditorEgressHopInsert):
        payload = item.model_dump(mode="python")
        payload["hop"] = item.hop.model_dump(mode="json")
        return payload
    if isinstance(item, EditorEgressHopPatch):
        payload = item.model_dump(mode="python")
        payload["changes"] = item.changes.model_dump(mode="json", exclude_unset=True)
        return payload
    return item.model_dump(mode="python")


class NewNativeGroupInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    name: str = Field(min_length=1, max_length=128)
    path_name: str = Field(min_length=1, max_length=128)
    hops: list[NativeHopInput] = Field(min_length=1, max_length=3)


class NewNativePathInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    path_name: str = Field(min_length=1, max_length=128)
    hops: list[NativeHopInput] = Field(min_length=1, max_length=3)


class NativeEgressHopInsertInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    position: int = Field(strict=True, ge=0, le=3)
    hop: NativeHopInput


class NativeEgressHopPatchFields(BaseModel):
    """Write-only fields: omitted values retain the protected stored value."""

    model_config = ConfigDict(extra="forbid")
    endpoint: str | None = Field(default=None, min_length=3, max_length=265)
    private_key: str | None = Field(default=None, min_length=44, max_length=44)
    peer_public_key: str | None = Field(default=None, min_length=44, max_length=44)
    pre_shared_key: str | None = Field(default=None, min_length=44, max_length=44)
    clear_pre_shared_key: bool | None = Field(default=None, strict=True)
    tunnel_address: str | None = Field(default=None, min_length=3, max_length=64)
    allowed_ip: str | None = Field(default=None, min_length=3, max_length=64)
    mtu: int | None = Field(default=None, strict=True, ge=576, le=9000)
    keepalive: int | None = Field(default=None, strict=True, ge=0, le=600)
    amnezia: AmneziaWGInput | None = None
    clear_amnezia: bool | None = Field(default=None, strict=True)
    public_key: str | None = Field(default=None, min_length=43, max_length=43)
    sni: str | None = Field(default=None, min_length=4, max_length=253)
    user_id: UUID | None = None


class NativeEgressHopPatchInput(NativeEgressHopPatchFields):
    expected_revision: int = Field(strict=True, ge=1)


class NativeHopOrderInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    from_index: int = Field(strict=True, ge=0, le=2)
    to_index: int = Field(strict=True, ge=0, le=2)


class ProtectedNativeJsonInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    document: dict


class NativeEgressEndpointInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    endpoint: str = Field(min_length=3, max_length=265)


class NativeRealityUpdateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    bind_host: str = Field(min_length=7, max_length=45)
    port: int = Field(strict=True, ge=1024, le=65535)


class NativeRealityCreateInput(NativeRealityUpdateInput):
    name: str = Field(min_length=1, max_length=128)
    sni: str = Field(min_length=4, max_length=253)
    destination: str = Field(min_length=6, max_length=260)
    private_key: str = Field(min_length=43, max_length=43)
    short_id: str = Field(min_length=2, max_length=16)
    vless_user_id: UUID


class PresetBindingAttachFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    block_id: UUID
    expected_block_revision: int = Field(strict=True, ge=1)
    pin: bool = True
    insertion_mode: Literal["append", "replace", "merge", "concat"] = "append"
    target_pointer: str | None = Field(default=None, max_length=256)


class PresetBindingAttachInput(PresetBindingAttachFields):
    expected_revision: int = Field(strict=True, ge=1)


class EditorPresetBindingAttach(PresetBindingAttachFields):
    operation: Literal["preset_binding_attach"]


class EditorPresetBindingDetach(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["preset_binding_detach"]
    block_id: UUID


EditorPresetBindingChange = Annotated[
    EditorPresetBindingAttach | EditorPresetBindingDetach,
    Field(discriminator="operation"),
]


class NativeEntriesAppendInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    entries: list[dict] = Field(min_length=1, max_length=3)


class AntiDpiProfileFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=63)
    strategy: str = Field(min_length=3, max_length=70)
    options: dict = Field(default_factory=dict)


class AntiDpiProfileInput(AntiDpiProfileFields):
    expected_revision: int = Field(strict=True, ge=1)


class AntiDpiProfileReplaceFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    strategy: str = Field(min_length=3, max_length=70)
    options: dict = Field(default_factory=dict)


class AntiDpiProfileReplaceInput(AntiDpiProfileReplaceFields):
    expected_revision: int = Field(strict=True, ge=1)


class AntiDpiManualFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=63)
    binding: str | dict


class AntiDpiManualInput(AntiDpiManualFields):
    expected_revision: int = Field(strict=True, ge=1)


class AntiDpiManualRebindFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    binding: str | dict


class AntiDpiManualRebindInput(AntiDpiManualRebindFields):
    expected_revision: int = Field(strict=True, ge=1)


class AntiDpiAutomaticFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target: str = Field(min_length=9, max_length=2048)
    profiles: list[str] = Field(min_length=1, max_length=4)
    transport: Literal["https", "http3"] = "https"
    fallback: str | None = Field(default=None, max_length=63)


class AntiDpiAutomaticInput(AntiDpiAutomaticFields):
    expected_revision: int = Field(strict=True, ge=1)


class EditorAntiDpiProfileCreate(AntiDpiProfileFields):
    operation: Literal["anti_dpi_profile_create"]


class EditorAntiDpiProfileUpdate(AntiDpiProfileReplaceFields):
    operation: Literal["anti_dpi_profile_update"]
    name: str = Field(min_length=1, max_length=63)


class EditorAntiDpiProfileRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["anti_dpi_profile_remove"]
    name: str = Field(min_length=1, max_length=63)


class EditorAntiDpiDirectCreate(AntiDpiManualFields):
    operation: Literal["anti_dpi_direct_create"]


class EditorAntiDpiDirectUpdate(AntiDpiManualRebindFields):
    operation: Literal["anti_dpi_direct_update"]
    name: str = Field(min_length=1, max_length=63)


class EditorAntiDpiAutomaticSet(AntiDpiAutomaticFields):
    operation: Literal["anti_dpi_automatic_set"]
    inbound: str = Field(min_length=1, max_length=128)


class EditorAntiDpiAutomaticRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["anti_dpi_automatic_remove"]
    inbound: str = Field(min_length=1, max_length=128)


EditorAntiDpiChange = Annotated[
    EditorAntiDpiProfileCreate | EditorAntiDpiProfileUpdate | EditorAntiDpiProfileRemove |
    EditorAntiDpiDirectCreate | EditorAntiDpiDirectUpdate |
    EditorAntiDpiAutomaticSet | EditorAntiDpiAutomaticRemove,
    Field(discriminator="operation"),
]


class NativeGroupPolicyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    strategy: Literal["round-robin", "selector"]
    default: str | None = Field(default=None, max_length=128)


class NativeEntryReplaceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    entry: dict


class NativeRouteLinkInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    mode: Literal["direct", "group"]
    group_name: str | None = Field(default=None, max_length=128)


class EditorRoutingLinkInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    mode: Literal["direct", "group"]
    group_name: str | None = Field(default=None, max_length=128)


class EditorGroupPolicyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    strategy: Literal["round-robin", "selector", "url-test"]
    default: str | None = Field(default=None, max_length=128)
    url: str | None = Field(default=None, max_length=256)
    interval: int | None = Field(default=None, strict=True)
    timeout: int | None = Field(default=None, strict=True)
    tolerance: int | None = Field(default=None, strict=True)
    lazy: bool | None = None

    @model_validator(mode="after")
    def validate_policy_fields(self):
        options = (self.url, self.interval, self.timeout, self.tolerance, self.lazy)
        if self.strategy == "url-test":
            if self.default is not None or all(value is None for value in options):
                raise ValueError("URL-test needs a probe change and no selector default")
        elif any(value is not None for value in options):
            raise ValueError("Only URL-test may contain probe settings")
        return self


class EditorRuleAdd(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_rule_add"]
    scope: Literal["inbounds", "routing", "rule_sets"] = "inbounds"
    name: str = Field(min_length=1, max_length=128)
    kind: Literal["ip_cidr", "domain_keyword", "domain", "domain_suffix", "subdomains", "all", "any", "not"]
    values: list[str] = Field(min_length=1, max_length=16)
    action: Literal["allow", "block"]
    destination: str | None = Field(default=None, max_length=128)
    no_resolve: bool | None = Field(default=None, strict=True)


class EditorRuleReplace(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_rule_replace"]
    scope: Literal["inbounds", "routing", "rule_sets"] = "inbounds"
    name: str = Field(min_length=1, max_length=128)
    index: int = Field(strict=True, ge=0, le=63)
    kind: Literal["ip_cidr", "domain_keyword", "domain", "domain_suffix", "subdomains", "all", "any", "not"]
    values: list[str] = Field(min_length=1, max_length=16)
    action: Literal["allow", "block"]
    destination: str | None = Field(default=None, max_length=128)
    no_resolve: bool | None = Field(default=None, strict=True)


class EditorRuleRetarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_rule_retarget"]
    scope: Literal["inbounds", "routing", "rule_sets"] = "inbounds"
    name: str = Field(min_length=1, max_length=128)
    index: int = Field(strict=True, ge=0, le=63)
    action: Literal["allow", "block"]
    destination: str | None = Field(default=None, max_length=128)
    no_resolve: bool | None = Field(default=None, strict=True)


class EditorRuleReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_rule_insert_reference", "native_rule_replace_reference"]
    scope: Literal["routing", "rule_sets"]
    name: str = Field(min_length=1, max_length=128)
    index: int = Field(strict=True, ge=0, le=64)
    reference: str = Field(min_length=1, max_length=128)


class EditorRuleMove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_rule_move"]
    scope: Literal["inbounds", "routing", "rule_sets"] = "inbounds"
    name: str = Field(min_length=1, max_length=128)
    index: int = Field(strict=True, ge=0, le=63)
    to_index: int = Field(strict=True, ge=0, le=63)


class EditorRuleFallback(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_rule_fallback"]
    scope: Literal["inbounds", "routing", "rule_sets"] = "inbounds"
    name: str = Field(min_length=1, max_length=128)
    destination: str | None = Field(..., min_length=1, max_length=128)


class EditorRuleRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_rule_remove"]
    scope: Literal["inbounds", "routing", "rule_sets"] = "inbounds"
    name: str = Field(min_length=1, max_length=128)
    index: int = Field(strict=True, ge=0, le=63)


EditorRuleChange = Annotated[
    EditorRuleAdd | EditorRuleReplace | EditorRuleRetarget | EditorRuleMove |
    EditorRuleFallback | EditorRuleRemove | EditorRuleReference,
    Field(discriminator="operation"),
]


class EditorListenerDnsSet(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["listener_dns_set"]
    name: str = Field(min_length=1, max_length=128)
    servers: list[str] = Field(min_length=1, max_length=16)


class EditorListenerDnsRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["listener_dns_remove"]
    name: str = Field(min_length=1, max_length=128)


class ScopeDnsSet(EditorListenerDnsSet):
    operation: Literal["scope_dns_set"]
    name: str = Field(max_length=63)


class ScopeDnsRemove(EditorListenerDnsRemove):
    operation: Literal["scope_dns_remove"]
    name: str = Field(max_length=63)


EditorDnsChange = Annotated[
    EditorListenerDnsSet | EditorListenerDnsRemove | ScopeDnsSet | ScopeDnsRemove, Field(discriminator="operation"),
]


class EditorQuicListener(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["hysteria2_create", "hysteria2_update"]
    name: str = Field(min_length=1, max_length=128)
    address: str = Field(min_length=3, max_length=64)
    password: str | None = Field(default=None, min_length=1, max_length=255)
    certificate: str | None = Field(default=None, min_length=1, max_length=65536)
    private_key: str | None = Field(default=None, min_length=1, max_length=16384)
    udp_enabled: bool = Field(strict=True)


class EditorLocalProxyCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["local_proxy_create"]
    name: str = Field(min_length=1, max_length=128)
    kind: Literal["mixed", "socks"]
    port: int = Field(strict=True, ge=1024, le=65535)
    username: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=1, max_length=255)


class EditorLocalProxyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["local_proxy_update"]
    name: str = Field(min_length=1, max_length=128)
    port: int | None = Field(default=None, strict=True, ge=1024, le=65535)
    username: str | None = Field(default=None, max_length=255)
    password: str | None = Field(default=None, max_length=255)


class EditorXhttpCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["xhttp_create"]
    name: str = Field(min_length=1, max_length=128)
    bind_host: str = Field(min_length=7, max_length=15)
    port: int = Field(strict=True, ge=1024, le=65535)
    path: str = Field(min_length=1, max_length=256)


class EditorXhttpUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["xhttp_update"]
    name: str = Field(min_length=1, max_length=128)
    bind_host: str = Field(min_length=7, max_length=15)
    port: int = Field(strict=True, ge=1024, le=65535)
    path: str = Field(min_length=1, max_length=256)


class EditorWireguardCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["wireguard_create"]
    name: str = Field(min_length=1, max_length=128)
    bind_host: str = Field(min_length=7, max_length=45)
    port: int = Field(strict=True, ge=1024, le=65535)
    mtu: int = Field(strict=True, ge=576, le=9000)
    amnezia: AmneziaWGInput | None = None
    private_key: str = Field(min_length=44, max_length=44)
    address: str = Field(min_length=3, max_length=64)
    peer_public_key: str = Field(min_length=44, max_length=44)
    peer_allowed_ip: str = Field(min_length=3, max_length=64)
    peer_pre_shared_key: str | None = Field(default=None, min_length=44, max_length=44)


class EditorWireguardUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["wireguard_update"]
    name: str = Field(min_length=1, max_length=128)
    bind_host: str = Field(min_length=7, max_length=45)
    port: int = Field(strict=True, ge=1024, le=65535)
    mtu: int = Field(strict=True, ge=576, le=9000)
    amnezia: AmneziaWGInput | None = None


class EditorRealityCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["reality_create"]
    name: str = Field(min_length=1, max_length=128)
    bind_host: str = Field(min_length=7, max_length=45)
    port: int = Field(strict=True, ge=1024, le=65535)
    sni: str = Field(min_length=4, max_length=253)
    destination: str = Field(min_length=6, max_length=260)
    private_key: str = Field(min_length=43, max_length=43)
    short_id: str = Field(min_length=2, max_length=16)
    vless_user_id: UUID


class EditorRealityUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["reality_update"]
    name: str = Field(min_length=1, max_length=128)
    bind_host: str = Field(min_length=7, max_length=45)
    port: int = Field(strict=True, ge=1024, le=65535)


class EditorWireguardPeerCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["wireguard_peer_create"]
    name: str = Field(min_length=1, max_length=128)
    public_key: str = Field(min_length=44, max_length=44)
    allowed_ip: str = Field(min_length=3, max_length=64)
    pre_shared_key: str | None = Field(default=None, min_length=44, max_length=44)


class EditorWireguardPeerUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["wireguard_peer_update"]
    name: str = Field(min_length=1, max_length=128)
    index: int = Field(strict=True, ge=0, le=31)
    allowed_ip: str = Field(min_length=3, max_length=64)
    pre_shared_key: str | None = Field(default=None, min_length=44, max_length=44)
    clear_pre_shared_key: bool = Field(default=False, strict=True)


class EditorWireguardPeerRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["wireguard_peer_remove"]
    name: str = Field(min_length=1, max_length=128)
    index: int = Field(strict=True, ge=0, le=31)


EditorInboundChange = Annotated[
    EditorQuicListener | EditorLocalProxyCreate | EditorLocalProxyUpdate |
    EditorXhttpCreate | EditorXhttpUpdate |
    EditorWireguardCreate | EditorWireguardUpdate |
    EditorRealityCreate | EditorRealityUpdate |
    EditorWireguardPeerCreate | EditorWireguardPeerUpdate | EditorWireguardPeerRemove,
    Field(discriminator="operation"),
]


class EditorNativeEntryRemove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_entry_remove"]
    kind: Literal["listener", "group"]
    name: str = Field(min_length=1, max_length=128)


class EditorNativeEntriesAppend(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_entries_append"]
    entries: list[dict] = Field(min_length=1, max_length=3)


class EditorNativeEntryReplace(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["native_entry_replace"]
    kind: Literal["listener", "group"]
    name: str = Field(min_length=1, max_length=128)
    entry: dict


class EditorPath(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["path_set", "path_remove"]
    section: Literal["groups", "chains", "probes"]
    name: str = Field(min_length=1, max_length=128)
    create: bool
    members: list[str] = Field(default_factory=list, max_length=16)
    strategy: Literal["round-robin", "selector", "url-test"] = "round-robin"
    default: str | None = None
    probe: str | None = None
    url: str | None = Field(default=None, max_length=256)
    interval: int | None = Field(default=None, strict=True, ge=5, le=3600)
    timeout: int | None = Field(default=None, strict=True, ge=100, le=60000)
    tolerance: int | None = Field(default=None, strict=True, ge=0, le=10000)
    lazy: bool | None = Field(default=None, strict=True)


class EditorEndpoint(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["endpoint_edit"]
    direction: Literal["inbound", "outbound"]
    create: bool
    name: str = Field(min_length=1, max_length=123)
    protocol: str = Field(min_length=1, max_length=32)
    path: str | None = Field(default=None, max_length=512)
    wrapper_password: str | None = Field(default=None, max_length=1024)
    cipher: str | None = Field(default=None, max_length=40)
    udp_enabled: bool | None = Field(default=None, strict=True)
    address: str | None = Field(default=None, max_length=320)
    username: str | None = Field(default=None, max_length=255)
    password: str | None = Field(default=None, max_length=1024)
    uuid: str | None = Field(default=None, max_length=36)
    sni: str | None = Field(default=None, max_length=253)
    certificate: str | None = Field(default=None, max_length=65536)
    private_key: str | None = Field(default=None, max_length=16384)


class EditorPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["policy_unlink", "policy_create_set", "policy_copy", "policy_link", "policy_remove", "policy_set"]
    section: Literal["routing", "rule_sets"]
    name: str = Field(min_length=1, max_length=128)
    listener: str | None = Field(default=None, max_length=128)
    target: str | None = Field(default=None, max_length=128)
    references: list[str] | None = Field(default=None, max_length=64)


class EditorRenameObject(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["rename_object"]
    kind: Literal["group", "listener"]
    name: str = Field(min_length=1, max_length=128)
    new_name: str = Field(min_length=1, max_length=128)


class EditorReloadGrace(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["reload_grace"]
    seconds: Annotated[int, Field(strict=True, ge=0, le=86400)] | None


class EditorImport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["import_document"]
    document: dict


class EditorRestore(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Literal["restore_document"]
    revision: int = Field(strict=True, ge=1)


EditorEntryChange = Annotated[
    EditorNativeEntryRemove | EditorNativeEntriesAppend | EditorNativeEntryReplace | EditorPath | EditorEndpoint | EditorReloadGrace | EditorImport | EditorRestore | EditorPolicy | EditorRenameObject,
    Field(discriminator="operation"),
]


class EditorDocumentInput(BaseModel):
    """One revision-fenced editor save; omitted areas are unchanged."""
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(strict=True, ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=128)
    protected_document: dict | None = None
    inbound_changes: list[EditorInboundChange] = Field(default_factory=list, max_length=64)
    egress_changes: list[EditorEgressChange] = Field(default_factory=list, max_length=64)
    anti_dpi_changes: list[EditorAntiDpiChange] = Field(default_factory=list, max_length=64)
    preset_binding_changes: list[EditorPresetBindingChange] = Field(default_factory=list, max_length=32)
    entry_changes: list[EditorEntryChange] = Field(default_factory=list, max_length=32)
    routing_links: list[EditorRoutingLinkInput] = Field(default_factory=list, max_length=32)
    group_policies: list[EditorGroupPolicyInput] = Field(default_factory=list, max_length=32)
    dns_changes: list[EditorDnsChange] = Field(default_factory=list, max_length=32)
    rule_changes: list[EditorRuleChange] = Field(default_factory=list, max_length=32)


class CopyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    expected_revision: int = Field(strict=True, ge=1)


class ApplyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_uuid: UUID
    expected_generation: int = Field(strict=True, ge=1)
    expected_profile_revision: int = Field(strict=True, ge=0)
    expected_config_revision: int = Field(strict=True, ge=1)


@router.get("")
async def list_blazecore_configs(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    items = await repository.list_saved(db)
    return {"items": items, "count": len(items)}


@router.post("", status_code=201)
async def create_blazecore_config(
    body: NewConfigInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
):
    try:
        return await application.create_saved_configuration(db, body.name)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Configuration name already exists") from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}")
async def get_blazecore_config(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Resolve a direct document URL without exposing protected native entries."""
    row = await repository.saved_row(db, str(config_id))
    if row is None:
        raise HTTPException(404, "Saved BlazeCore configuration was not found")
    from app.core_configs_catalog.document import is_document_source

    try:
        supported = is_document_source(row["encrypted_native_config"])
    except (TypeError, ValueError, KeyError):
        supported = False
    return {**repository.metadata(row), "editor_format": "json-v1" if supported else "unsupported"}


@router.get("/{config_id}/local-proxies")
async def list_blazecore_local_proxies(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_local_proxy_editor(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/{config_id}/local-proxies")
async def create_blazecore_local_proxy(
    config_id: UUID, body: NewLocalProxyInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.add_local_proxy(db, str(config_id), body.expected_revision,
            body.name, body.kind, body.port, body.username, body.password)
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/local-proxies/{entry_name}")
async def patch_blazecore_local_proxy(
    config_id: UUID, entry_name: str, body: UpdateLocalProxyInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.update_local_proxy(db, str(config_id), body.expected_revision,
            entry_name, body.username, body.password, body.port)
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/preset-bindings")
async def list_blazecore_preset_bindings(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.core_configs_catalog.preset_bindings import BindingConflict, list_saved_bindings

    try:
        return await list_saved_bindings(db, str(config_id))
    except BindingConflict as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native configuration is unavailable") from exc


@router.post("/{config_id}/preset-bindings/preview")
async def preview_blazecore_preset_binding(
    config_id: UUID, body: PresetBindingAttachInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.composable_presets.domain import CompositionError
    from app.core_configs_catalog.preset_bindings import BindingConflict, preview_attach

    try:
        return await preview_attach(db, str(config_id), body.expected_revision,
                                    str(body.block_id), body.expected_block_revision,
                                    insertion_mode=body.insertion_mode, target_pointer=body.target_pointer)
    except BindingConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, CompositionError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{config_id}/preset-bindings", status_code=201)
async def attach_blazecore_preset_binding(
    config_id: UUID, body: PresetBindingAttachInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    from app.composable_presets.domain import CompositionError
    from app.core_configs_catalog.preset_bindings import BindingConflict, attach

    try:
        return await attach(db, str(config_id), body.expected_revision,
                            str(body.block_id), body.expected_block_revision, pin=body.pin,
                            insertion_mode=body.insertion_mode, target_pointer=body.target_pointer)
    except BindingConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, CompositionError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/{config_id}/preset-bindings/{block_id}")
async def detach_blazecore_preset_binding(
    config_id: UUID, block_id: UUID, expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    from app.core_configs_catalog.preset_bindings import BindingConflict, detach

    try:
        return await detach(db, str(config_id), expected_revision, str(block_id))
    except BindingConflict as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/{config_id}/anti-dpi")
async def get_saved_anti_dpi(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_anti_dpi(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected Anti-DPI configuration unavailable") from exc


@router.post("/{config_id}/anti-dpi/profiles", status_code=201)
async def create_saved_anti_dpi_profile(
    config_id: UUID, body: AntiDpiProfileInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.modify_saved_anti_dpi(
            db, str(config_id), body.expected_revision, "create_profile",
            name=body.name, strategy=body.strategy, options=body.options,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.put("/{config_id}/anti-dpi/profiles/{profile_name}")
async def replace_saved_anti_dpi_profile(
    config_id: UUID, profile_name: str, body: AntiDpiProfileReplaceInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.modify_saved_anti_dpi(
            db, str(config_id), body.expected_revision, "replace_profile",
            name=profile_name, strategy=body.strategy, options=body.options,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/{config_id}/anti-dpi/profiles/{profile_name}")
async def delete_saved_anti_dpi_profile(
    config_id: UUID, profile_name: str, expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.modify_saved_anti_dpi(
            db, str(config_id), expected_revision, "remove_profile", name=profile_name,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{config_id}/anti-dpi/direct", status_code=201)
async def create_saved_anti_dpi_direct(
    config_id: UUID, body: AntiDpiManualInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.modify_saved_anti_dpi(
            db, str(config_id), body.expected_revision, "create_direct",
            name=body.name, binding=body.binding,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/anti-dpi/direct/{group_name}")
async def update_saved_anti_dpi_direct(
    config_id: UUID, group_name: str, body: AntiDpiManualRebindInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.modify_saved_anti_dpi(
            db, str(config_id), body.expected_revision, "update_direct",
            name=group_name, binding=body.binding,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.put("/{config_id}/anti-dpi/automatic/{inbound_name}")
async def set_saved_anti_dpi_automatic(
    config_id: UUID, inbound_name: str, body: AntiDpiAutomaticInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.modify_saved_anti_dpi(
            db, str(config_id), body.expected_revision, "set_automatic",
            inbound=inbound_name, target=body.target, profiles=body.profiles,
            transport=body.transport, fallback=body.fallback,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/{config_id}/anti-dpi/automatic/{inbound_name}")
async def remove_saved_anti_dpi_automatic(
    config_id: UUID, inbound_name: str, expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.modify_saved_anti_dpi(
            db, str(config_id), expected_revision, "set_automatic",
            inbound=inbound_name, target="", profiles=[], clear=True,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/egress-capabilities")
async def get_blazecore_egress_capabilities(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.core_configs_catalog.egress import NATIVE_EGRESS_HOP_TYPES

    if await repository.saved_row(db, str(config_id)) is None:
        raise HTTPException(404, "Saved BlazeCore configuration does not exist")
    return {"protocols": list(NATIVE_EGRESS_HOP_TYPES), "max_hops": 3,
            "max_group_paths": 16, "runtime_state": "not_queued"}


@router.post("/{config_id}/egress-groups", status_code=201)
async def create_blazecore_egress_group(
    config_id: UUID, body: NewNativeGroupInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.add_saved_native_egress(
            db, str(config_id), body.expected_revision, name=body.name,
            path_name=body.path_name,
            hops=[hop.model_dump(mode="json") for hop in body.hops],
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{config_id}/egress-groups/{group_name}/paths", status_code=201)
async def add_blazecore_egress_path(
    config_id: UUID, group_name: str, body: NewNativePathInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.add_saved_native_egress_path(
            db, str(config_id), body.expected_revision, group_name=group_name,
            path_name=body.path_name,
            hops=[hop.model_dump(mode="json") for hop in body.hops],
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/{config_id}/egress-groups/{group_name}/paths/{path_name}")
async def remove_blazecore_egress_path(
    config_id: UUID, group_name: str, path_name: str, expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.delete_saved_native_egress_path(
            db, str(config_id), expected_revision, group_name=group_name,
            path_name=path_name,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{config_id}/egress-groups/{group_name}/paths/{path_name}/hops", status_code=201)
async def insert_blazecore_egress_hop(
    config_id: UUID, group_name: str, path_name: str, body: NativeEgressHopInsertInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.insert_saved_native_egress_hop(
            db, str(config_id), body.expected_revision, group_name=group_name,
            path_name=path_name, position=body.position,
            hop=body.hop.model_dump(mode="json"),
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/egress-groups/{group_name}/paths/{path_name}/hop-order")
async def reorder_blazecore_egress_hop(
    config_id: UUID, group_name: str, path_name: str, body: NativeHopOrderInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.reorder_saved_native_egress_hop(
            db, str(config_id), body.expected_revision, group_name=group_name,
            path_name=path_name, from_index=body.from_index, to_index=body.to_index,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/{config_id}/egress-groups/{group_name}/paths/{path_name}/hops/{hop_index}")
async def remove_blazecore_egress_hop(
    config_id: UUID, group_name: str, path_name: str, hop_index: int, expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.remove_saved_native_egress_hop(
            db, str(config_id), expected_revision, group_name=group_name,
            path_name=path_name, hop_index=hop_index,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/egress-groups/{group_name}/paths/{path_name}/hops/{hop_index}")
async def patch_blazecore_egress_hop(
    config_id: UUID, group_name: str, path_name: str, hop_index: int,
    body: NativeEgressHopPatchInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        changes = body.model_dump(mode="json", exclude_unset=True, exclude={"expected_revision"})
        return await application.patch_saved_native_egress_hop(
            db, str(config_id), body.expected_revision, group_name=group_name,
            path_name=path_name, hop_index=hop_index, changes=changes,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/egress-groups/{group_name}/paths/{path_name}/hops/{hop_index}/endpoint")
async def patch_blazecore_egress_endpoint(
    config_id: UUID, group_name: str, path_name: str, hop_index: int,
    body: NativeEgressEndpointInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.patch_saved_native_egress_endpoint(
            db, str(config_id), body.expected_revision, group_name=group_name,
            path_name=path_name, hop_index=hop_index, endpoint=body.endpoint,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/reality-listeners")
async def list_saved_reality_listeners(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_reality_editor(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native REALITY document is unavailable") from exc


@router.post("/{config_id}/reality-listeners", status_code=201)
async def create_saved_reality_listener(
    config_id: UUID, body: NativeRealityCreateInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.add_saved_reality_listener(
            db, str(config_id), body.expected_revision,
            **body.model_dump(exclude={"expected_revision"}, mode="json"),
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/reality-listeners/{entry_name}")
async def patch_saved_reality_listener(
    config_id: UUID, entry_name: str, body: NativeRealityUpdateInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.patch_saved_reality_listener(
            db, str(config_id), body.expected_revision, entry_name,
            body.bind_host, body.port,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/wireguard-listeners/{entry_name}/peers")
async def list_blazecore_wireguard_peers(
    config_id: UUID, entry_name: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_wireguard_peers(db, str(config_id), entry_name)
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{config_id}/wireguard-listeners/{entry_name}/peers", status_code=201)
async def create_blazecore_wireguard_peer(
    config_id: UUID, entry_name: str, body: WireguardPeerAddInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.save_saved_wireguard_peer(
            db, str(config_id), body.expected_revision, entry_name, index=None,
            allowed_ip=body.allowed_ip, public_key=body.public_key,
            pre_shared_key=body.pre_shared_key,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/wireguard-listeners/{entry_name}/peers/{index}")
async def update_blazecore_wireguard_peer(
    config_id: UUID, entry_name: str, index: int, body: WireguardPeerEditInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.save_saved_wireguard_peer(
            db, str(config_id), body.expected_revision, entry_name, index=index,
            allowed_ip=body.allowed_ip, pre_shared_key=body.pre_shared_key,
            clear_pre_shared_key=body.clear_pre_shared_key,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/{config_id}/wireguard-listeners/{entry_name}/peers/{index}")
async def remove_blazecore_wireguard_peer(
    config_id: UUID, entry_name: str, index: int, expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.delete_saved_wireguard_peer(
            db, str(config_id), expected_revision, entry_name, index,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/rules")
async def get_blazecore_native_rules(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_native_rule_summaries(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/{config_id}/dns")
async def get_blazecore_listener_dns(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_listener_dns(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/{config_id}/inbounds")
async def list_blazecore_native_inbounds(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_native_inbound_editor(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native inbound document is unavailable") from exc


@router.get("/{config_id}/tls-targets")
async def list_blazecore_tls_listener_targets(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_tls_listener_targets(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native TLS configuration is unavailable") from exc


@router.get("/{config_id}/wireguard-listeners")
async def list_saved_wireguard_listeners(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_wireguard_editor(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native WireGuard document is unavailable") from exc


@router.post("/{config_id}/wireguard-listeners", status_code=201)
async def create_saved_wireguard_listener(
    config_id: UUID, body: WireguardCreateInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.add_saved_wireguard_listener(
            db, str(config_id), body.expected_revision,
            **body.model_dump(exclude={"expected_revision"}),
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/wireguard-listeners/{entry_name}")
async def patch_saved_wireguard_listener(
    config_id: UUID, entry_name: str, body: WireguardUpdateInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.patch_saved_wireguard_listener(
            db, str(config_id), body.expected_revision, entry_name,
            **body.model_dump(exclude={"expected_revision"}),
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/xhttp-listeners")
async def list_saved_managed_xhttp(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_managed_xhttp_editor(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native configuration is unavailable") from exc


@router.post("/{config_id}/xhttp-listeners", status_code=201)
async def create_saved_managed_xhttp(
    config_id: UUID, body: NewManagedXhttpInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.add_managed_xhttp(
            db, str(config_id), body.expected_revision, body.name,
            body.bind_host, body.port, body.path,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/xhttp-listeners/{entry_name}")
async def patch_saved_managed_xhttp(
    config_id: UUID, entry_name: str, body: UpdateManagedXhttpInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.update_managed_xhttp(
            db, str(config_id), body.expected_revision, entry_name,
            body.bind_host, body.port, body.path,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/editor-controls")
async def get_blazecore_editor_controls(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_editor_controls(db, str(config_id))
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(409, "Modern editor controls are unavailable") from exc


@router.get("/{config_id}/protected-json")
async def get_saved_protected_native_json(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.list_saved_protected_json(db, str(config_id))
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native JSON is unavailable") from exc


@router.put("/{config_id}/protected-json")
async def save_protected_native_json(
    config_id: UUID, body: ProtectedNativeJsonInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    from app.core_configs_catalog.native_json_view import NativeJsonEditError

    try:
        return await application.update_saved_protected_json(
            db, str(config_id), body.expected_revision, body.document,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except NativeJsonEditError as exc:
        if pointer := getattr(exc, "pointer", None):
            raise HTTPException(422, {"code": "protected_field", "pointer": pointer}) from exc
        raise HTTPException(422, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/new/editor-document", status_code=201)
async def create_blazecore_editor_document(
    body: EditorDocumentInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
    editor: AdminDetails = Depends(require_permission("cores", "update")),
):
    if not body.name or not body.name.strip() or body.expected_revision != 1:
        raise HTTPException(422, "A new document requires a name and initial revision")
    try:
        return await _save_editor_document("new", body, db)
    except Exception:
        await db.rollback()
        raise


@router.put("/{config_id}/editor-document")
async def save_blazecore_editor_document(
    config_id: UUID, body: EditorDocumentInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    return await _save_editor_document(str(config_id), body, db)


async def _save_editor_document(config_id: str, body: EditorDocumentInput, db: AsyncSession):
    from app.core_configs_catalog.native_json_view import NativeJsonEditError

    try:
        result = await application.update_saved_editor_document(
            db, str(config_id), body.expected_revision, name=body.name,
            protected_document=body.protected_document,
            inbound_changes=[item.model_dump(mode="python") for item in body.inbound_changes],
            egress_changes=[_editor_egress_change_payload(item) for item in body.egress_changes],
            anti_dpi_changes=[item.model_dump(mode='python') for item in body.anti_dpi_changes],
            preset_binding_changes=[item.model_dump(mode='python') for item in body.preset_binding_changes],
            entry_changes=[item.model_dump() for item in body.entry_changes],
            routing_links=[item.model_dump() for item in body.routing_links],
            group_policies=[item.model_dump() for item in body.group_policies],
            dns_changes=[item.model_dump() for item in body.dns_changes],
            rule_changes=[item.model_dump() for item in body.rule_changes],
        )
        return {**result, "editor_format": "json-v1"}
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Saved document or preset binding conflict") from None
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except NativeJsonEditError as exc:
        if pointer := getattr(exc, "pointer", None):
            raise HTTPException(422, {"code": "protected_field", "pointer": pointer}) from exc
        raise HTTPException(422, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{config_id}/editor-document/preview")
async def preview_blazecore_editor_document(
    config_id: UUID | Literal["new"], body: EditorDocumentInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    from app.core_configs_catalog.native_json_view import NativeJsonEditError

    try:
        return await application.preview_saved_editor_document(
            db, str(config_id), body.expected_revision, protected_document=body.protected_document,
            inbound_changes=[item.model_dump(mode="python") for item in body.inbound_changes],
            egress_changes=[_editor_egress_change_payload(item) for item in body.egress_changes],
            anti_dpi_changes=[item.model_dump(mode='python') for item in body.anti_dpi_changes],
            preset_binding_changes=[item.model_dump(mode='python') for item in body.preset_binding_changes],
            entry_changes=[item.model_dump() for item in body.entry_changes],
            routing_links=[item.model_dump() for item in body.routing_links],
            group_policies=[item.model_dump() for item in body.group_policies],
            dns_changes=[item.model_dump() for item in body.dns_changes],
            rule_changes=[item.model_dump() for item in body.rule_changes],
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except NativeJsonEditError as exc:
        if pointer := getattr(exc, "pointer", None):
            raise HTTPException(422, {"code": "protected_field", "pointer": pointer}) from exc
        raise HTTPException(422, str(exc)) from exc
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/{config_id}/native-entries/{kind}/{entry_name}")
async def remove_blazecore_native_entry(
    config_id: UUID, kind: Literal["listener", "group"], entry_name: str,
    expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    """Delete one sealed named entry; unresolved dependencies fail closed."""
    try:
        return await application.remove_saved_native_entry(
            db, str(config_id), expected_revision, kind, entry_name,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.put("/{config_id}/native-entries/{kind}/{entry_name}")
async def replace_blazecore_native_entry(
    config_id: UUID, kind: Literal["listener", "group"], entry_name: str,
    body: NativeEntryReplaceInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    """Explicit replacement of one sealed native entry; existing secrets are not projected."""
    try:
        return await application.replace_saved_native_entry(
            db, str(config_id), body.expected_revision, kind, entry_name, body.entry,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.patch("/{config_id}/egress-groups/{group_name}/policy")
async def patch_blazecore_egress_policy(
    config_id: UUID, group_name: str, body: NativeGroupPolicyInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.update_saved_native_group_policy(
            db, str(config_id), body.expected_revision, group_name,
            body.strategy, body.default,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/{config_id}/native-entries", status_code=201)
async def append_blazecore_native_entries(
    config_id: UUID, body: NativeEntriesAppendInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    """Append only; original encrypted credentials and published endpoints survive."""
    try:
        return await application.append_saved_native_entries(
            db, str(config_id), body.expected_revision, body.entries,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/routing-links")
async def list_blazecore_routing_links(
    config_id: UUID | Literal["new"], db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    editor_format: Literal["json-v1"] | None = None,
):
    try:
        return await application.list_saved_native_routes(db, str(config_id), document_v1=editor_format == "json-v1")
    except application.SavedConfigurationError as exc:
        raise HTTPException(409 if editor_format else 404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, "Protected native routing graph is unavailable") from exc


@router.patch("/{config_id}/routing-links/{inbound_name}")
async def patch_blazecore_routing_link(
    config_id: UUID, inbound_name: str, body: NativeRouteLinkInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        return await application.update_saved_native_route(
            db, str(config_id), body.expected_revision, inbound_name, body.mode, body.group_name,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/from-node", status_code=201)
async def capture_blazecore_config(
    body: CaptureInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
    __: AdminDetails = Depends(require_permission("nodes", "read")),
):
    try:
        return await application.capture_node_configuration(db, str(body.node_uuid), body.name)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Configuration name already exists") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.patch("/{config_id}")
async def rename_blazecore_config(
    config_id: UUID, body: RenameInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    try:
        name = configuration_name(body.name)
        changed = await repository.rename_saved(db, str(config_id), body.expected_revision, name)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Configuration name already exists") from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if not changed:
        raise HTTPException(409, "Saved configuration changed or was removed")
    return {"id": str(config_id), "name": name, "revision": body.expected_revision + 1}


class PrepareApply(ApplyInput):
    rollback_revision: int | None = Field(default=None, strict=True, ge=1)


class ConfirmedApply(ApplyInput):
    operation_id: UUID | None = None
    confirm_disruption: bool = Field(default=False, strict=True)


@router.post("/{config_id}/apply-plan")
async def prepare_assignment(
    config_id: UUID, body: PrepareApply, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.core_configs_catalog.apply_plan import prepare

    try:
        return await prepare(db, str(config_id), body)
    except ValueError as exc:
        raise HTTPException(409, "Candidate unavailable") from exc


@router.get("/{config_id}/apply-plan/{operation_id}")
async def read_assignment_plan(
    config_id: UUID, operation_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.core_configs_catalog.apply_plan import lookup

    return await lookup(db, str(config_id), str(operation_id))


@router.put("/{config_id}/assign")
async def assign_blazecore_config(
    config_id: UUID, body: ConfirmedApply, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("nodes", "update_core")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    from app.core_configs_catalog.apply_plan import lookup, replay

    operation = str(body.operation_id) if body.operation_id else None
    if operation is not None:
        previous = await replay(db, str(config_id), body)
        if previous:
            return previous
        plan = await lookup(db, str(config_id), operation)
        if plan.get("disruptive") and not body.confirm_disruption:
            raise HTTPException(409, "Confirm possible connection interruption")
    try:
        return await application.apply_saved_configuration(
            db, str(body.node_uuid), str(config_id),
            expected_generation=body.expected_generation,
            expected_profile_revision=body.expected_profile_revision,
            expected_config_revision=body.expected_config_revision, operation_id=operation,
        )
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        # Includes stale/missing protected preset binding preflight failure.
        raise HTTPException(409, "Saved Core preset binding is stale or incompatible") from exc


@router.post("/{config_id}/copy", status_code=201)
async def copy_blazecore_config(
    config_id: UUID, body: CopyInput, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
    __: AdminDetails = Depends(require_permission("cores", "read")),
):
    try:
        return await application.duplicate_saved_configuration(
            db, str(config_id), body.expected_revision, body.name,
        )
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Configuration name already exists") from None
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{config_id}/assignments")
async def blazecore_config_assignments(
    config_id: UUID, db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
    __: AdminDetails = Depends(require_permission("nodes", "read")),
):
    from app.core_configs_catalog.document import is_document_source

    source = await repository.saved_row(db, str(config_id))
    if source is None:
        raise HTTPException(404, "Saved BlazeCore configuration was not found")
    try:
        modern = is_document_source(source["encrypted_native_config"])
    except (TypeError, ValueError, KeyError):
        modern = False
    items = await repository.list_assignments(db, str(config_id), document_v1=modern)
    if not modern:
        return {"items": items, "count": len(items)}
    from sqlalchemy import select

    from app.db.models import core_editor_history as history

    versions = dict((await db.execute(select(history.c.document, history.c.revision).where(
        history.c.blaze_id == str(config_id), history.c.document.like("node:%"),
    ))).all())
    for item in items:
        item["rollback_revision"] = versions.get("node:" + item["node_uuid"])
    blocked = []
    targets = await repository.assignment_targets(db, blocked=blocked)
    return {"items": items, "count": len(items), "targets": targets, "blocked": blocked}


@router.delete("/{config_id}", status_code=204)
async def delete_blazecore_config(
    config_id: UUID, expected_revision: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "delete")),
):
    try:
        await application.remove_saved_configuration(db, str(config_id), expected_revision)
    except application.SavedConfigurationError as exc:
        raise HTTPException(409, str(exc)) from exc
