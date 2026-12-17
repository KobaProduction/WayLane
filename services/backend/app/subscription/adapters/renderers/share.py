import base64
import random
import secrets
from collections import defaultdict
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime as dt, timedelta
from functools import partial
from uuid import UUID

from jdatetime import date as jd

from app.core_wireguard_deployment.domain import pick_peer_ip_for_inbound
from app.db.models import SubscriptionStatus
from app.models.status_emojis import STATUS_EMOJIS
from app.models.subscription import SubscriptionInboundData
from app.models.subscription_models import SubscriptionWithInbounds
from app.subscription.application.xray_balancers import XrayBalancer, select_xray_balancers
from app.subscription.domain.delivery_headers import inject_body_placement as _place_metadata_comments
from app.subscription_display.domain import has_markup_unsafe_chars, has_oversized_format_spec, readable_size

from .clash import ClashConfiguration, ClashMetaConfiguration
from .links import StandardLinks
from .outline import OutlineConfiguration
from .singbox import SingBoxConfiguration
from .wireguard import WireGuardConfiguration
from .xray import XrayConfiguration

# Public import retained for existing renderer consumers.
inject_body_placement = _place_metadata_comments

SERVER_IP = "127.0.0.1"
SERVER_IPV6 = "[::1]"

# Transports only the Xray JSON format can express.
XRAY_ONLY_NETWORKS = frozenset({"xdrive"})


type ConfigBuilder = (
    StandardLinks | XrayConfiguration | SingBoxConfiguration | ClashConfiguration |
    ClashMetaConfiguration | OutlineConfiguration | WireGuardConfiguration
)
type EndpointReader = Callable[[UUID], Awaitable[Sequence[tuple[SubscriptionInboundData, dict]]]]
type BalancerReader = Callable[[], Awaitable[list[XrayBalancer]]]
type HostReader = Callable[[], Awaitable[dict[int, SubscriptionInboundData]]]


_TEMPLATE_BUILDERS = {
    "clash": (ClashConfiguration, "clash_template_content", "CLASH_SUBSCRIPTION_TEMPLATE"),
    "clash_meta": (ClashMetaConfiguration, "clash_template_content", "CLASH_SUBSCRIPTION_TEMPLATE"),
    "sing_box": (SingBoxConfiguration, "singbox_template_content", "SINGBOX_SUBSCRIPTION_TEMPLATE"),
    "xray": (XrayConfiguration, "xray_template_content", "XRAY_SUBSCRIPTION_TEMPLATE"),
}


def _build_subscription_config(config_format: str, templates: dict[str, str]) -> ConfigBuilder | None:
    common = {
        "user_agent_template_content": templates["USER_AGENT_TEMPLATE"],
        "grpc_user_agent_template_content": templates["GRPC_USER_AGENT_TEMPLATE"],
    }
    if config_format == "links":
        return StandardLinks(**common)
    if entry := _TEMPLATE_BUILDERS.get(config_format):
        builder, keyword, template = entry
        return builder(**common, **{keyword: templates[template]})
    if config_format == "outline":
        return OutlineConfiguration()
    if config_format == "wireguard":
        return WireGuardConfiguration()
    return None


async def render_subscription(
    user: SubscriptionWithInbounds, config_format: str, as_base64: bool, randomize_order: bool,
    *, read_endpoints: EndpointReader | None, read_balancers: BalancerReader | None,
    read_hosts: HostReader | None, read_templates: Callable[[], Awaitable[dict[str, str]]],
    read_xray_templates: Callable[[], Awaitable[dict[int, str]]], read_settings: Callable,
) -> str | bytes:
    templates = await read_templates()
    overrides = await read_xray_templates() if config_format == "xray" else None
    builder = _build_subscription_config(config_format, templates)
    if builder is None:
        raise ValueError(f'Unsupported format "{config_format}"')
    settings = await read_settings()
    custom = get_effective_custom_variables(user, settings.custom_variables)
    variables = setup_format_variables(user, settings.custom_variables)
    config = await process_inbounds_and_tags(
        user, variables, builder, templates, xray_template_overrides=overrides, randomize_order=randomize_order,
        custom_variables=custom, read_endpoints=read_endpoints, read_balancers=read_balancers, read_hosts=read_hosts,
    )
    return base64.b64encode(config.encode()).decode() if as_base64 and not isinstance(config, bytes) else config


def format_time_left(seconds_left: int) -> str:
    if not seconds_left or seconds_left <= 0:
        return "∞"

    minutes, _ = divmod(seconds_left, 60)
    hours, minutes = divmod(minutes, 60)
    days, hours = divmod(hours, 24)
    months, days = divmod(days, 30)

    result = []
    if months:
        result.append(f"{int(months)}m")
    if days:
        result.append(f"{int(days)}d")
    if hours and (days < 7):
        result.append(f"{int(hours)}h")
    if minutes and not (months or days):
        result.append(f"{int(minutes)}m")
    return " ".join(result)


def _custom_variable_parts(custom_variable) -> tuple[str | None, str]:
    if isinstance(custom_variable, dict):
        key = custom_variable.get("key")
        value = custom_variable.get("value", "")
    else:
        key = getattr(custom_variable, "key", None)
        value = getattr(custom_variable, "value", "")
    return (str(key) if key else None), str(value or "")


def get_effective_custom_variables(
    user: SubscriptionWithInbounds, custom_variables: list | tuple | None = None
) -> list:
    variables = list(custom_variables or [])
    admin_variables = getattr(getattr(user, "admin", None), "custom_variables", None) or []
    variables.extend(admin_variables)
    return variables


def apply_custom_format_variables(format_variables: dict, custom_variables: list | tuple | None = None) -> dict:
    if not custom_variables:
        return format_variables

    custom_keys = {key for key, _ in (_custom_variable_parts(variable) for variable in custom_variables) if key}
    base_variables = defaultdict(
        lambda: "<missing>",
        {key: value for key, value in format_variables.items() if key not in custom_keys},
    )

    for variable in custom_variables:
        key, raw_value = _custom_variable_parts(variable)
        if not key:
            continue
        try:
            format_variables[key] = raw_value.format_map(base_variables)
        except ValueError, KeyError:
            format_variables[key] = raw_value

    return format_variables


def _format_dynamic_value(value, format_variables: dict):
    if isinstance(value, str):
        if has_oversized_format_spec(value):
            # Formatting would build the padded result first; a value saved before the size check stays raw text
            return value
        try:
            return value.format_map(format_variables)
        except ValueError, KeyError, AttributeError, IndexError, TypeError:
            # A value the variables cannot fill (stray brace, {0}, {X.y}) is kept as it is
            return value
    if isinstance(value, list):
        return [_format_dynamic_value(item, format_variables) for item in value]
    if isinstance(value, dict):
        return {key: _format_dynamic_value(item, format_variables) for key, item in value.items()}
    return value


def setup_format_variables(user: SubscriptionWithInbounds, custom_variables: list | tuple | None = None) -> dict:
    custom = get_effective_custom_variables(user, custom_variables)
    expiry_values = _expiry_template_values(user, dt.now(UTC))
    traffic_values = _traffic_template_values(user)
    variables = defaultdict(
        lambda: "<missing>",
        {
            "SERVER_IP": SERVER_IP, "SERVER_IPV6": SERVER_IPV6, "SUBSCRIPTION_UUID": str(user.uuid),
            "DATA_USAGE": readable_size(user.used_traffic), **traffic_values, **expiry_values,
            "STATUS_EMOJI": STATUS_EMOJIS.get(user.status.value),
            "ADMIN_USERNAME": user.admin.username if user.admin else "",
        },
    )
    return apply_custom_format_variables(variables, custom)


def _expiry_template_values(user: SubscriptionWithInbounds, now: dt) -> dict:
    expire, duration = user.expire, user.on_hold_expire_duration
    days, left, date, jalali = "?", "?", "?", "?"
    if user.status == SubscriptionStatus.on_hold:
        if duration:
            days, left, date, jalali = timedelta(seconds=duration).days, format_time_left(duration), "-", "-"
    elif expire is not None:
        expire_date = expire.date()
        date = expire_date.strftime("%Y-%m-%d")
        jalali = jd.fromgregorian(year=expire_date.year, month=expire_date.month, day=expire_date.day).strftime("%Y-%m-%d")
        remaining = expire - now
        days, left = (remaining.days + 1, format_time_left(remaining.total_seconds())) if now < expire else ("0", "0")
    return {"DAYS_LEFT": days, "EXPIRE_DATE": date, "JALALI_EXPIRE_DATE": jalali, "TIME_LEFT": left}


def _traffic_template_values(user: SubscriptionWithInbounds) -> dict:
    if not user.data_limit:
        return {"DATA_LIMIT": "?", "DATA_LEFT": "?", "USAGE_PERCENTAGE": "?"}
    return {
        "DATA_LIMIT": readable_size(user.data_limit),
        "DATA_LEFT": readable_size(max(user.data_limit - user.used_traffic, 0)),
        "USAGE_PERCENTAGE": round((user.used_traffic / user.data_limit) * 100.0, 2),
    }


async def filter_hosts(
    hosts: list[SubscriptionInboundData], user_status: SubscriptionStatus
) -> list[SubscriptionInboundData]:
    return [host for host in hosts if not host.status or user_status in host.status]


async def process_host(
    inbound: SubscriptionInboundData,
    format_variables: dict,
    inbounds: list[str],
    proxies: dict,
    custom_variables: list | tuple | None = None,
) -> None | tuple[SubscriptionInboundData, dict]:
    """Select per-request host values without mutating the shared host snapshot."""
    if inbound.inbound_tag not in inbounds:
        return None
    settings = _host_user_settings(inbound, proxies)
    if settings is None:
        return None
    format_variables.update({"PROTOCOL": inbound.protocol, "TRANSPORT": inbound.network})
    apply_custom_format_variables(format_variables, custom_variables)
    concrete = _sample_host(inbound, format_variables)
    return _copy_rendered_host(inbound, concrete, format_variables), settings


def _host_user_settings(inbound: SubscriptionInboundData, proxies: dict) -> dict | None:
    raw = proxies.get(inbound.protocol)
    if not raw:
        return None
    settings = dict(raw)
    if (subject := proxies.get("_subscription_uuid")) is not None:
        settings["_subscription_uuid"] = subject
    if inbound.protocol == "wireguard":
        settings["peer_ips"] = pick_peer_ip_for_inbound(inbound.wireguard_local_address, settings.get("peer_ips") or [])
    return settings


@dataclass(frozen=True)
class HostSample:
    sni: str
    request_host: str
    address: str
    port: int
    reality_short_id: str | None


def _sample_host(inbound: SubscriptionInboundData, variables: dict) -> HostSample:
    salt = secrets.token_hex(8)
    sni = _sample_host_label(inbound.tls_config.sni, salt, variables)
    host = _sample_host_label(inbound.transport_config.host, salt, variables)
    address = random.choice(inbound.address).replace("*", salt) if inbound.address else ""
    port = random.choice(inbound.port) if inbound.port else 0
    reality = random.choice(inbound.tls_config.reality_short_ids) if inbound.tls_config.reality_short_ids else (
        inbound.tls_config.reality_short_id
    )
    return HostSample(sni, host, address, port, reality)


def _sample_host_label(choices: list | str, salt: str, variables: dict) -> str:
    sample = random.choice(choices).replace("*", salt) if isinstance(choices, list) and choices else ""
    return _format_dynamic_value(sample, variables) if sample else ""


def _transport_format(inbound: SubscriptionInboundData, sample: HostSample, variables: dict) -> dict:
    host = sample.sni if inbound.use_sni_as_host and sample.sni else sample.request_host
    path = inbound.transport_config.path
    attrs = {"host": host, "path": _format_dynamic_value(path, variables) if path else ""}
    for name in ("request", "response"):
        if value := getattr(inbound.transport_config, name, None):
            attrs[name] = _format_dynamic_value(value, variables)
    return attrs


def _copy_rendered_host(inbound: SubscriptionInboundData, sample: HostSample, variables: dict) -> SubscriptionInboundData:
    transport = _transport_format(inbound, sample, variables)
    return inbound.model_copy(update={
        "tls_config": inbound.tls_config.model_copy(update={"sni": sample.sni, "reality_short_id": sample.reality_short_id}),
        "transport_config": inbound.transport_config.model_copy(update=transport),
        "address": sample.address, "port": sample.port,
    })


async def _prepare_download_settings(
    download_data: SubscriptionInboundData,
    format_variables: dict,
    inbounds: list[str],
    proxies: dict,
    client_templates: dict[str, str],
    custom_variables: list | tuple | None,
    conf: StandardLinks
    | XrayConfiguration
    | SingBoxConfiguration
    | ClashConfiguration
    | ClashMetaConfiguration
    | OutlineConfiguration
    | WireGuardConfiguration,
) -> SubscriptionInboundData | dict | None:
    result = await process_host(download_data, format_variables, inbounds, proxies, custom_variables)

    if not result:
        return

    download_copy, _ = result

    if isinstance(download_copy.address, str):
        download_copy.address = _format_dynamic_value(download_copy.address, format_variables)

    if isinstance(conf, StandardLinks):
        xc = XrayConfiguration(
            xray_template_content=client_templates["XRAY_SUBSCRIPTION_TEMPLATE"],
            user_agent_template_content=client_templates["USER_AGENT_TEMPLATE"],
            grpc_user_agent_template_content=client_templates["GRPC_USER_AGENT_TEMPLATE"],
        )
        return xc._download_config(download_copy, link_format=True)

    return download_copy


type XrayMember = tuple[str, SubscriptionInboundData, dict]


@dataclass(frozen=True)
class HostRender:
    user: SubscriptionWithInbounds
    variables: dict
    proxy: dict
    templates: dict[str, str]
    overrides: dict[int, str] | None
    custom: list | tuple | None


async def process_inbounds_and_tags(
    user: SubscriptionWithInbounds, format_variables: dict, conf: ConfigBuilder,
    client_templates: dict[str, str], xray_template_overrides: dict[int, str] | None = None,
    randomize_order: bool = False, custom_variables: list | tuple | None = None, *,
    read_endpoints: EndpointReader | None = None, read_balancers: BalancerReader | None = None,
    read_hosts: HostReader | None = None,
) -> str | bytes:
    proxy = user.proxy_settings.dict()
    proxy["_subscription_uuid"] = user.uuid
    context = HostRender(user, format_variables, proxy, client_templates, xray_template_overrides, custom_variables)
    entries = await _renderable_host_entries(user, randomize_order, read_hosts)
    suppressed = await _render_balancers_for_config(conf, entries, context, read_balancers)
    for host_id, host in entries:
        if host_id not in suppressed:
            await _add_host_to_config(conf, host, context)
    await _add_confirmed_endpoints(conf, user.uuid, read_endpoints)
    return conf.render()


async def _renderable_host_entries(user: SubscriptionWithInbounds, randomize: bool, read: HostReader | None) -> list:
    hosts = await read() if read is not None else {}
    entries = [(key, host) for key, host in hosts.items() if not host.status or user.status in host.status]
    if randomize and len(entries) > 1:
        random.shuffle(entries)
    return entries


async def _render_balancers_for_config(
    conf: ConfigBuilder, entries: list, context: HostRender, read: BalancerReader | None,
) -> set[int]:
    if not isinstance(conf, XrayConfiguration) or read is None:
        return set()
    return await select_xray_balancers(
        await read(), dict(entries),
        partial(_prepare_balancer_member, context), partial(_emit_balancer, conf, context),
    )


async def _prepare_balancer_member(
    context: HostRender, host: SubscriptionInboundData,
) -> XrayMember | None:
    processed = await process_host(
        host, context.variables.copy(), context.user.inbounds, context.proxy, context.custom,
    )
    if not processed:
        return None
    inbound, settings = processed
    address = _format_dynamic_value(inbound.address, context.variables)
    return None if has_markup_unsafe_chars(address) else (address, inbound, settings)


async def _emit_balancer(
    conf: XrayConfiguration, context: HostRender, balancer: XrayBalancer, members: list[XrayMember],
) -> bool:
    # Only complete groups need XHTTP download processing; member variables stay isolated.
    for _, inbound, _ in members:
        download = getattr(inbound.transport_config, "download_settings", None)
        if isinstance(download, SubscriptionInboundData):
            inbound.transport_config.download_settings = await _prepare_download_settings(
                download, context.variables.copy(), context.user.inbounds, context.proxy,
                context.templates, context.custom, conf,
            )
    return conf.add_balancer(
        balancer_id=balancer.id, name=_format_dynamic_value(balancer.name, context.variables),
        members=members, strategy=balancer.strategy, probe_interval=balancer.probe_interval,
    )


async def _add_host_to_config(conf: ConfigBuilder, host: SubscriptionInboundData, context: HostRender) -> None:
    xray = isinstance(conf, XrayConfiguration)
    if not xray and host.network in XRAY_ONLY_NETWORKS:
        return
    resolved = await process_host(host, context.variables, context.user.inbounds, context.proxy, context.custom)
    if not resolved:
        return
    inbound, settings = resolved
    remark = _format_dynamic_value(inbound.remark, context.variables)
    address = _format_dynamic_value(inbound.address, context.variables)
    # Links print the address unencoded; templates and old stored hosts must not insert markup.
    if has_markup_unsafe_chars(address):
        return
    await _prepare_host_download(conf, inbound, context)
    if xray:
        template = _host_xray_template(inbound, context.overrides)
        conf.add(remark=remark, address=address, inbound=inbound, settings=settings, template_content=template)
    else:
        conf.add(remark=remark, address=address, inbound=inbound, settings=settings)


def _host_xray_template(inbound: SubscriptionInboundData, overrides: dict[int, str] | None) -> str | None:
    if overrides is None or not isinstance(inbound.subscription_templates, dict):
        return None
    template_id = inbound.subscription_templates.get("xray")
    return overrides.get(template_id) if isinstance(template_id, int) else None


async def _prepare_host_download(conf: ConfigBuilder, inbound: SubscriptionInboundData, context: HostRender) -> None:
    download = getattr(inbound.transport_config, "download_settings", None)
    if not download:
        return
    if isinstance(download, SubscriptionInboundData):
        download = await _prepare_download_settings(
            download, context.variables, context.user.inbounds, context.proxy, context.templates, context.custom, conf,
        )
    if hasattr(inbound.transport_config, "download_settings"):
        inbound.transport_config.download_settings = download


async def _add_confirmed_endpoints(conf: ConfigBuilder, user_id: UUID, read: EndpointReader | None) -> None:
    # BlazeCore endpoints arrive after the ordinary host catalog and share its native format builders.
    if read is None or not isinstance(conf, (
        StandardLinks, XrayConfiguration, SingBoxConfiguration, ClashConfiguration, ClashMetaConfiguration,
    )):
        return
    for inbound, settings in await read(user_id):
        conf.add(remark=inbound.remark, address=inbound.address, inbound=inbound, settings=settings)


def encode_title(text: str) -> str:
    return f"base64:{base64.b64encode(text.encode()).decode()}"
