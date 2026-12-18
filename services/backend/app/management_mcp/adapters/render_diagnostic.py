"""Run the real subscription formatter using only synthetic inputs and no runtime delivery adapters."""

import hashlib
import json
import logging
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from uuid import UUID

from app.db.base import GetDB
from app.db.models import SubscriptionStatus
from app.management_mcp.adapters.inspection import SqlInspection
from app.management_mcp.adapters.inspection_tools import RegisteredId, SubscriptionInput
from app.management_mcp.adapters.tool_spec import ToolSpec
from app.management_mcp.application.render_diagnostic import render_diagnostic
from app.management_mcp.domain.access import AccessDenied, Principal, ToolRejected
from app.management_mcp.domain.render_diagnostic import PreviewFormat
from app.models.proxy import ProxyTable, VlessSettings
from app.models.subscription import SubscriptionInboundData, TCPTransportConfig, TLSConfig
from app.models.subscription_models import SubscriptionWithInbounds
from app.subscription.adapters.renderers.share import render_subscription
from app.subscription.application.render_config import render_config

logger = logging.getLogger("waylane.management_mcp.render_preview")

# RFC 5737 documentation address; this diagnostic never contacts it.
FIXTURE_HOST = "192.0.2.1"
FIXTURE_TAG = "offline-format-fixture"
FIXTURE_SUBJECT = UUID("00000000-0000-4000-8000-000000000033")
FIXTURE_CREDENTIAL = UUID("00000000-0000-4000-8000-000000000034")


class RenderingInput(SubscriptionInput):
    node_uuid: RegisteredId
    format: PreviewFormat


@dataclass(frozen=True)
class _FixtureSettings:
    custom_variables: tuple = ()


def _fixture_account() -> SubscriptionWithInbounds:
    return SubscriptionWithInbounds(
        uuid=FIXTURE_SUBJECT,
        status=SubscriptionStatus.active,
        used_traffic=0,
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
        inbounds=[FIXTURE_TAG],
        proxy_settings=ProxyTable(vless=VlessSettings(id=FIXTURE_CREDENTIAL)),
    )


async def _fixture_hosts() -> dict[int, SubscriptionInboundData]:
    return {
        1: SubscriptionInboundData(
            remark=FIXTURE_TAG,
            inbound_tag=FIXTURE_TAG,
            protocol="vless",
            address=[FIXTURE_HOST],
            port=[1],
            network="tcp",
            tls_config=TLSConfig(),
            transport_config=TCPTransportConfig(),
        ),
    }


async def _fixture_templates() -> dict[str, str]:
    return {
        "USER_AGENT_TEMPLATE": "{}",
        "GRPC_USER_AGENT_TEMPLATE": "{}",
        "XRAY_SUBSCRIPTION_TEMPLATE": '{"outbounds":[]}',
        "SINGBOX_SUBSCRIPTION_TEMPLATE": "{}",
    }


async def _fixture_xray_overrides() -> dict[int, str]:
    return {}


async def _fixture_settings() -> _FixtureSettings:
    return _FixtureSettings()


class _SyntheticRenderer:
    async def randomize(self) -> bool:
        return False

    async def render(
        self,
        user: SubscriptionWithInbounds,
        *,
        format_name: str,
        as_base64: bool,
        randomize: bool,
    ) -> str | bytes:
        return await render_subscription(
            user,
            format_name,
            as_base64,
            randomize,
            read_endpoints=None,
            read_balancers=None,
            read_hosts=_fixture_hosts,
            read_templates=_fixture_templates,
            read_xray_templates=_fixture_xray_overrides,
            read_settings=_fixture_settings,
        )


def _matches_fixture(body: str | bytes, target: PreviewFormat) -> bool:
    if len(body) > 4096:
        return False
    document = json.loads(body)
    if target == "xray":
        (outbound,) = document[0]["outbounds"]
        (endpoint,) = outbound["settings"]["vnext"]
        (client,) = endpoint["users"]
        return (
            outbound["protocol"] == "vless"
            and endpoint["address"] == FIXTURE_HOST
            and client["id"] == str(FIXTURE_CREDENTIAL)
        )
    (outbound,) = document["outbounds"]
    return (
        outbound["type"] == "vless"
        and outbound["server"] == FIXTURE_HOST
        and outbound["uuid"] == str(FIXTURE_CREDENTIAL)
    )


async def synthetic_format_probe(target: PreviewFormat) -> bool:
    if target not in ("xray", "sing_box"):
        return False
    try:
        body, media_type = await render_config(_SyntheticRenderer(), _fixture_account(), target)
        return media_type == "application/json" and _matches_fixture(body, target)
    except ValueError, KeyError, TypeError, IndexError, AttributeError:
        return False  # The diagnostic never serializes a body or an exception to the MCP caller.


def _redacted_reference(*fields: str) -> str:
    return hashlib.sha256(json.dumps(fields, separators=(",", ":")).encode()).hexdigest()[:16]


def _audit(principal: Principal, args: RenderingInput, outcome: str, *, grants_checked: bool) -> None:
    actor = _redacted_reference(principal.issuer, principal.subject, principal.client_id)
    subject = _redacted_reference(args.subscription_uuid) if grants_checked else "-"
    node = _redacted_reference(args.node_uuid) if grants_checked else "-"
    logger.info(
        "MCP actor=%s action=preview_subscription_rendering subscription_ref=%s node_ref=%s "
        "format=%s mode=synthetic revision=none approval=none outcome=%s",
        actor,
        subject,
        node,
        args.format,
        outcome,
    )


async def _read_and_preview(principal: Principal, args: RenderingInput):
    async with GetDB() as db:
        return await render_diagnostic(
            SqlInspection(db),
            synthetic_format_probe,
            principal,
            UUID(args.subscription_uuid),
            UUID(args.node_uuid),
            args.format,
        )


async def _render_tool(principal: Principal, args: RenderingInput) -> dict:
    try:
        result = await _read_and_preview(principal, args)
    except AccessDenied:
        _audit(principal, args, "denied", grants_checked=False)
        raise
    except ToolRejected as exc:
        _audit(principal, args, exc.code, grants_checked=True)
        raise
    except Exception:
        _audit(principal, args, "operation_failed", grants_checked=False)
        raise
    _audit(principal, args, result.rendering, grants_checked=True)
    return asdict(result)


def render_tools() -> tuple[ToolSpec, ...]:
    return (
        ToolSpec(
            "preview_subscription_rendering",
            "Check local admission and recorded node status, then test one synthetic client format; no live feed or tunnel.",
            RenderingInput,
            _render_tool,
            (("diagnose", "subscription"), ("diagnose", "node")),
        ),
    )
