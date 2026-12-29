"""Wire-neutral validation for HTTP and protobuf Node heartbeat adapters."""

from ipaddress import IPv4Address, IPv6Address, ip_address
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.node_oci_settings.domain.images import valid_pinned_image


class NodeMachineMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope: Literal["agent-runtime"] = "agent-runtime"
    hostname: str = Field(min_length=1, max_length=128)
    os: str = Field(min_length=1, max_length=32)
    arch: str = Field(min_length=1, max_length=32)
    cpu_percent: float | None = Field(default=None, ge=0, le=100, allow_inf_nan=False)
    cpu_logical_count: int = Field(ge=1, le=4096)
    memory_total_bytes: int = Field(ge=0)
    memory_available_bytes: int = Field(ge=0)
    disk_total_bytes: int = Field(ge=0)
    disk_free_bytes: int = Field(ge=0)
    load_1: float = Field(ge=0, le=100000)
    uptime_seconds: float = Field(ge=0, le=1000000000)
    agent_version: str | None = Field(default=None, pattern=r"^(?:dev|[0-9]+[.][0-9]+(?:[.][0-9]+)?(?:[.-][a-zA-Z0-9]+)*)$", max_length=32)
    internal_ips: list[str] | None = Field(default=None, max_length=32)

    @field_validator("internal_ips")
    @classmethod
    def private_addresses(cls, values):
        addresses = []
        for value in values or []:
            ip = ip_address(value)
            if not ip.is_private or ip.is_link_local or ip.is_loopback or ip.is_unspecified or ip.is_multicast:
                raise ValueError("Invalid internal address")
            addresses.append(str(ip))
        return list(dict.fromkeys(addresses))


class Heartbeat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_uuid: UUID
    node_version: str = Field(min_length=1, max_length=32)
    node_image: str | None = None
    reported_ipv4: str | None = None
    reported_ipv6: str | None = None
    capabilities: list[str] = Field(default_factory=list, max_length=64)
    machine_metrics: NodeMachineMetrics | None = None

    @field_validator("node_image")
    @classmethod
    def known_node_image(cls, value: str | None) -> str | None:
        if value not in (None, "", "waylane-node-seed:bootstrap") and not valid_pinned_image(value):
            raise ValueError("Node image must be an approved immutable digest")
        return value or None

    @field_validator("reported_ipv4", "reported_ipv6")
    @classmethod
    def literal_ip(cls, value: str | None, info) -> str | None:
        if value is None:
            return None
        try:
            parsed = ip_address(value)
        except ValueError as exc:
            raise ValueError("invalid IP address") from exc
        family = IPv4Address if info.field_name == "reported_ipv4" else IPv6Address
        if not isinstance(parsed, family) or not parsed.is_global:
            raise ValueError("must be a globally routable address of the correct family")
        return str(parsed)

    @field_validator("capabilities")
    @classmethod
    def valid_capabilities(cls, names: list[str]) -> list[str]:
        if len(set(names)) != len(names) or any(not n or len(n) > 64 for n in names):
            raise ValueError("invalid capabilities")
        return names
