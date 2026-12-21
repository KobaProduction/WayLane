from collections.abc import Callable
from contextlib import AbstractContextManager, nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime as dt
from functools import partial
from typing import Any, ClassVar
from uuid import UUID

from fastapi import Response
from fastapi.responses import HTMLResponse

from app.db import AsyncSession
from app.db.crud.device_tunnels import TunnelRequest
from app.db.crud.subscription import get_subscription_usages
from app.db.crud.wireguard import DevicePoolExhausted
from app.db.models import Subscription
from app.hwid_policy.adapters import resolve_effective_hwid_settings
from app.models.settings import (
    Application,
    ConfigFormat,
    HeaderPlacement,
    HWIDSettings,
    SubRule,
    Subscription as SubSettings,
)
from app.models.stats import SubscriptionUsageStatsList
from app.models.subscription import SubscriptionUsageQuery
from app.models.subscription_models import SubscriptionAccessResponse, SubscriptionWithInbounds
from app.operator_context.adapters import BaseOperation, OperatorType
from app.settings import hwid_settings, subscription_settings
from app.subscription.adapters.device_admission import SqlDeviceRegistry
from app.subscription.adapters.device_profiles import select_tunnel, tunnel_request
from app.subscription.adapters.legacy import FeedLookup
from app.subscription.adapters.management import SubscriptionManagementOperation
from app.subscription.adapters.native_delivery import SqlNativeDelivery
from app.subscription.adapters.render_config import SubscriptionRenderer
from app.subscription.adapters.renderers.share import (
    apply_custom_format_variables,
    encode_title,
    get_effective_custom_variables,
    render_subscription,
    setup_format_variables,
)
from app.subscription.application.device_admission import admit_device
from app.subscription.application.manual_links import authorize_manual_links, manual_links
from app.subscription.application.native_delivery import deliver_native
from app.subscription.application.render_config import render_config
from app.subscription.domain.browser_view import allows_browser_links, redact_import_urls, safe_browser_link
from app.subscription.domain.delivery_headers import format_headers, place_headers
from app.subscription.domain.delivery_policy import blocked_client, choose_head_delivery, first_client_rule
from app.subscription.domain.device import device_limit, requires_device, tunnel_device_limit
from app.subscription.domain.device_admission import DeviceAdmissionDenied, DeviceRejection, PresentedDevice
from app.subscription.domain.render_formats import render_format, render_is_base64
from app.subscription.response_policy import (
    Delivery,
    Denial,
    accepts_browser_html,
    add_migration_announcement,
    is_happ,
    legacy_link_notice,
    select_delivery,
)
from app.templates import render_template
from config import template_settings

_DEVICE_DENIAL_DETAILS = {
    DeviceRejection.identity_required: "HWID header required",
    DeviceRejection.cap_reached: "Device limit reached",
}


type PhaseRecorder = Callable[[str], AbstractContextManager[object]]


def _without_timing(_name: str) -> AbstractContextManager[object]:
    return nullcontext()


@dataclass(frozen=True)
class FeedRequest:
    token: str
    lookup: FeedLookup | None
    accept: str
    agent: str
    ip: str | None
    url: str
    device: PresentedDevice
    language: str = ""


def _migration_notice(request: FeedRequest, settings: SubSettings) -> str:
    if request.lookup and request.lookup.matched:
        return legacy_link_notice(settings.response_policy, request.language)
    return ""


class SubscriptionOperation(BaseOperation):
    def __init__(self, operator_type: OperatorType, *, observe_phase: PhaseRecorder = _without_timing) -> None:
        super().__init__(operator_type)
        self._observe_phase = observe_phase

    async def reject_blocked_client(self, db: AsyncSession, user_agent: str) -> None:
        """Enforce UA-specific denial consistently across public subscription routes.

        User-Agent is spoofable, so this is a delivery policy, not a durable
        revocation of previously issued VPN access on the Node.
        """
        settings = await subscription_settings()
        client = self.detect_client_rule(user_agent, settings.rules)
        if rejection := blocked_client(client, settings.response_policy.rules, user_agent):
            raise Denial(rejection.reason, rejection.detail, rejection.status)

    _SUB_CONFIG_LOAD: ClassVar[dict[str, bool]] = {
        "load_usage_logs": False,
        "load_groups": False,
        "load_lifetime_used_traffic": True,
    }
    _SUB_INFO_LOAD: ClassVar[dict[str, bool]] = {
        "load_usage_logs": False,
        "load_groups": True,
        "load_lifetime_used_traffic": True,
    }

    @staticmethod
    async def validated_subscription(
        db_user: Subscription, *, observe_phase: PhaseRecorder = _without_timing,
    ) -> SubscriptionWithInbounds:
        with observe_phase("subscription.user_model"):
            # Validate the ORM snapshot without lazy database access.
            # No alternate `id` or numeric identity exists for subscriptions.
            user = SubscriptionWithInbounds.model_validate(db_user.__dict__)
            user.subscription_uuid = db_user.uuid
        with observe_phase("subscription.inbounds"):
            user.inbounds = await db_user.inbounds()
        user.expire = db_user.expire
        user.lifetime_used_traffic = db_user.lifetime_used_traffic
        # Reuse the loaded subscription's committed UUID/nonce. No second
        # connection is opened to derive this private access token.
        user.subscription_url = await SubscriptionManagementOperation.generate_subscription_url(user, db_user)

        return user

    @staticmethod
    def detect_client_rule(user_agent: str, rules: list[SubRule]) -> SubRule | None:
        """Return the first matching subscription rule for the provided user agent."""
        return first_client_rule(rules, user_agent)

    @staticmethod
    def _format_profile_title(user: SubscriptionWithInbounds, variables: dict, settings: SubSettings) -> str:
        override = getattr(user.admin, "profile_title", None) if user.admin else None
        return SubscriptionOperation._format_with_fallback(override or settings.profile_title or "Subscription", variables)

    @staticmethod
    def _format_announce(settings: SubSettings, variables: dict) -> str:
        return SubscriptionOperation._format_with_fallback(settings.announce, variables)

    @staticmethod
    def _format_announce_url(settings: SubSettings, variables: dict) -> str:
        return SubscriptionOperation._format_with_fallback(settings.announce_url, variables)

    @staticmethod
    def _format_with_fallback(template: str | None, variables: dict) -> str:
        if not template:
            return ""
        try:
            return template.format_map(variables)
        except ValueError, KeyError:
            return template

    @staticmethod
    def create_response_headers(
        user: SubscriptionWithInbounds,
        request_url: str,
        sub_settings: SubSettings,
        inline: bool = False,
        extra_headers: dict[str, str] | None = None,
        extension: str = "",
    ) -> dict:
        """Create the native response metadata without expanding render details."""
        variables, title = SubscriptionOperation._response_variables(user, sub_settings, request_url)
        headers = SubscriptionOperation._standard_response_headers(
            user, sub_settings, variables, title, request_url=request_url, inline=inline, extension=extension,
        )
        if extra_headers:
            headers.update(extra_headers)
        headers["Cache-Control"] = "no-store"
        return headers

    @staticmethod
    def _response_variables(user: SubscriptionWithInbounds, settings: SubSettings, request_url: str) -> tuple[dict, str]:
        custom = get_effective_custom_variables(user, settings.custom_variables)
        variables = setup_format_variables(user, settings.custom_variables)
        variables["url"] = request_url
        title = variables["PROFILE_TITLE"] = SubscriptionOperation._format_profile_title(user, variables, settings)
        apply_custom_format_variables(variables, custom)
        return variables, title

    @staticmethod
    def _standard_response_headers(
        user: SubscriptionWithInbounds, settings: SubSettings, variables: dict, title: str, *,
        request_url: str, inline: bool, extension: str,
    ) -> dict[str, str]:
        disposition = "inline" if inline else "attachment"
        support = (getattr(user.admin, "support_url", None) if user.admin else None) or settings.support_url
        announce = SubscriptionOperation._format_announce(settings, variables)
        return {
            "content-disposition": f'{disposition}; filename="{user.uuid}{extension}"',
            "profile-web-page-url": request_url,
            "support-url": support,
            "profile-title": encode_title(title),
            "profile-update-interval": str(settings.update_interval),
            "subscription-userinfo": SubscriptionOperation._usage_header(user),
            "announce": encode_title(announce),
            "announce-url": SubscriptionOperation._format_announce_url(settings, variables),
        }

    @staticmethod
    def _usage_header(user: SubscriptionWithInbounds) -> str:
        expiry = int(user.expire.timestamp()) if user.expire else 0
        total = user.data_limit or 0
        return f"upload=0; download={user.used_traffic}; total={total}; expire={expiry}"

    @classmethod
    def _format_rule_response_headers(
        cls, rule: SubRule | None, format_variables: dict[str, str | int | float]
    ) -> dict[str, str]:
        return format_headers(rule.response_headers if rule else None, format_variables, encode_title)

    @classmethod
    def _format_subscription_response_headers(
        cls, sub_settings: SubSettings, format_variables: dict[str, str | int | float]
    ) -> dict[str, str]:
        return format_headers(sub_settings.response_headers, format_variables, encode_title)

    @classmethod
    def _split_headers_for_placement(
        cls,
        headers: dict[str, str],
        placement: HeaderPlacement,
        client_type: ConfigFormat | None,
    ) -> tuple[dict[str, str], list[str]]:
        """Split response headers into (still-HTTP headers, body comment lines) per placement setting."""
        spec = render_format(client_type)
        return place_headers(
            headers, in_body=placement != HeaderPlacement.header and spec is not None and spec.headers_in_body,
        )

    @staticmethod
    def create_info_response_headers(user: SubscriptionWithInbounds, sub_settings: SubSettings) -> dict:
        """Create response headers for /info endpoint with only support-url, announce, and announce-url."""
        # Prefer admin's support_url over subscription settings
        support_url = (getattr(user.admin, "support_url", None) if user.admin else None) or sub_settings.support_url
        custom_variables = get_effective_custom_variables(user, sub_settings.custom_variables)
        format_variables = setup_format_variables(user, sub_settings.custom_variables)
        apply_custom_format_variables(format_variables, custom_variables)
        formatted_announce = SubscriptionOperation._format_announce(sub_settings, format_variables)
        formatted_announce_url = SubscriptionOperation._format_announce_url(sub_settings, format_variables)

        headers = {
            "support-url": support_url,
            "announce": encode_title(formatted_announce),
            "announce-url": formatted_announce_url,
        }

        # Only include headers that have values
        return {k: v for k, v in headers.items() if v}

    async def fetch_config(self, db: AsyncSession, user: SubscriptionWithInbounds, client_type: ConfigFormat) -> tuple[str | bytes, str]:
        from app.host_rendering.adapters.runtime import host_manager

        await host_manager.ensure_catalog(db)
        port = SubscriptionRenderer(subscription_settings, render_subscription)
        return await render_config(port, user, client_type)

    @staticmethod
    def is_hwid_enabled(
        global_hwid_conf: HWIDSettings,
        effective_hwid_conf: HWIDSettings | None,
        user_hwid_limit: int | None,
        *,
        is_manual_sub: bool = False,
    ) -> bool:
        return requires_device(
            user_hwid_limit, effective_hwid_conf, manual=is_manual_sub,
            require_manual=global_hwid_conf.require_hwid_for_manual_sub,
        )

    @staticmethod
    def resolve_subscription_hwid_limit(
        user_hwid_limit: int | None,
        effective_hwid_conf: HWIDSettings | None,
    ) -> int | None:
        return device_limit(user_hwid_limit, effective_hwid_conf)

    async def is_user_hwid_enabled(self, db_user: Subscription, *, is_manual_sub: bool = False) -> bool:
        role_hwid_settings = db_user.admin.role.hwid if db_user.admin and db_user.admin.role else None
        global_hwid_conf: HWIDSettings = await hwid_settings()
        effective_hwid_conf = resolve_effective_hwid_settings(global_hwid_conf, role_hwid_settings)
        return self.is_hwid_enabled(
            global_hwid_conf,
            effective_hwid_conf,
            db_user.hwid_limit,
            is_manual_sub=is_manual_sub,
        )

    async def validate_and_register_hwid(
        self,
        db: AsyncSession,
        subscription_uuid: UUID,
        user_hwid_limit: int | None,
        role_hwid_settings: HWIDSettings | dict | None,
        x_hwid: str | None,
        x_device_os: str | None,
        x_ver_os: str | None,
        x_device_model: str | None,
        is_manual_sub: bool = False,
        tunnel: TunnelRequest | None = None,
    ):
        global_hwid_conf: HWIDSettings = await hwid_settings()
        effective_hwid_conf = resolve_effective_hwid_settings(global_hwid_conf, role_hwid_settings)

        # The effective positive device cap is strict: without an HWID there
        # is no safe way to count devices, so a client cannot bypass the cap
        # by omitting the header.
        # `forced` also requires the header without a numeric cap; explicit
        # subscription limit 0 remains the opt-out.
        if effective_hwid_conf is None or not effective_hwid_conf.enabled or user_hwid_limit == 0:
            if tunnel and not tunnel.optional:
                raise Denial("hwid_required", "WireGuard requires device identification")
            return

        limit = self.resolve_subscription_hwid_limit(user_hwid_limit, effective_hwid_conf)
        if tunnel:
            tunnel.limit = tunnel_device_limit(global_hwid_conf.wireguard_device_limit, limit)
        required = bool(tunnel and not tunnel.optional) or self.is_hwid_enabled(
            global_hwid_conf, effective_hwid_conf, user_hwid_limit, is_manual_sub=is_manual_sub,
        )
        await self._register_device(SqlDeviceRegistry(db, subscription_uuid, tunnel),
                                    PresentedDevice(x_hwid, x_device_os, x_ver_os, x_device_model), limit, required)

    @staticmethod
    async def _register_device(registry: SqlDeviceRegistry, presented: PresentedDevice, limit: int | None, required: bool):
        try:
            await admit_device(
                registry, presented, limit=limit, refresh_registration=registry.tunnel is not None,
                require_hwid=lambda: required,
                clock=lambda: dt.now(UTC),
            )
        except DevicePoolExhausted:
            raise Denial("service_unavailable", "WireGuard address pool unavailable", 503) from None
        except DeviceAdmissionDenied as exc:
            raise Denial(exc.reason.value, _DEVICE_DENIAL_DETAILS[exc.reason]) from None

    async def admit_subscription_device(
        self,
        db: AsyncSession,
        db_user: Subscription,
        token: str,
        user_agent: str,
        ip: str,
        x_hwid: str | None,
        x_device_os: str | None,
        x_ver_os: str | None,
        x_device_model: str | None,
        *,
        manual: bool = False,
        target: ConfigFormat = ConfigFormat.links,
        profile: SubscriptionWithInbounds | None = None,
    ) -> None:
        """Enforce the per-subscription HWID policy before serving configuration.

        Commercial authorization is performed by get_validated_sub beforehand.
        """
        tunnel = await tunnel_request(db, profile, db_user, target) if profile is not None else None
        if target == ConfigFormat.wireguard and tunnel is None:
            raise Denial("service_unavailable", "No WireGuard host available", 503)
        await self.validate_and_register_hwid(
            db, db_user.uuid, db_user.hwid_limit,
            db_user.admin.role.hwid if db_user.admin and db_user.admin.role else None,
            x_hwid, x_device_os, x_ver_os, x_device_model,
            is_manual_sub=manual, tunnel=tunnel,
        )
        if profile is not None:
            select_tunnel(profile, tunnel)

    async def allow_browser_links(
        self,
        db: AsyncSession,
        sub_settings: SubSettings,
        is_hwid_enabled: bool,
        hwid: str | None,
    ) -> bool:
        """Browser may display metadata without a device identity, never config.

        When device admission is enabled for this subscription, copying links
        and app import URLs requires an HWID and the same admission checks as
        native clients. Visibility controls do not grant an exception.
        """
        return allows_browser_links(
            allow_copy=sub_settings.allow_browser_config, show_configs=sub_settings.browser_display.config_links,
            requires_device=is_hwid_enabled, has_device=bool(hwid),
        )

    async def _authorize_manual_browser_links(
        self,
        db: AsyncSession,
        sub_settings: SubSettings,
        db_user: Subscription,
        token: str,
        user_agent: str,
        ip: str,
        is_hwid_enabled: bool,
        x_hwid: str | None,
        x_device_os: str | None,
        x_ver_os: str | None,
        x_device_model: str | None,
        profile: SubscriptionWithInbounds | None = None,
    ) -> bool:
        return await authorize_manual_links(
            partial(self.allow_browser_links, db, sub_settings, is_hwid_enabled, x_hwid),
            partial(
                self.admit_subscription_device, db, db_user, token, user_agent, ip,
                x_hwid, x_device_os, x_ver_os, x_device_model, manual=True, profile=profile,
            ),
        )

    async def user_subscription(
        self,
        db: AsyncSession,
        token: str,
        feed: FeedLookup | None = None,
        accept_language: str = "",
        accept_header: str = "",
        user_agent: str = "",
        ip: str | None = None,
        request_url: str = "",
        x_hwid: str | None = None,
        x_device_os: str | None = None,
        x_ver_os: str | None = None,
        x_device_model: str | None = None,
    ):
        """Select and serve one browser or native subscription representation."""
        request = FeedRequest(
            token, feed, accept_header, user_agent, ip, request_url,
            PresentedDevice(x_hwid, x_device_os, x_ver_os, x_device_model), accept_language,
        )
        settings = await subscription_settings()
        delivery = select_delivery(settings, request.agent, request.accept)
        db_user, user = await self._validated_feed(db, request, delivery)
        if delivery.browser:
            return await self._browser_feed(db, request, db_user, user, settings)
        return await self._native_feed(db, request, db_user, user, settings, delivery.client)

    async def _validated_feed(
        self, db: AsyncSession, request: FeedRequest, delivery: Delivery,
    ) -> tuple[Subscription, SubscriptionWithInbounds]:
        rule = delivery.client
        wireguard_fast = not delivery.browser and rule is not None and rule.target == ConfigFormat.wireguard
        with self._observe_phase("subscription.user_lookup"):
            account = await self.get_validated_sub(
                db, request.token, feed=request.lookup, load_admin_role=True, wireguard_fast=wireguard_fast,
                **self._SUB_CONFIG_LOAD,
            )
        user = await self.validated_subscription(account, observe_phase=self._observe_phase)
        if delivery.rejection:
            raise delivery.rejection
        return account, user

    async def _browser_feed(
        self, db: AsyncSession, request: FeedRequest, account: Subscription,
        user: SubscriptionWithInbounds, settings: SubSettings,
    ) -> HTMLResponse:
        requires_hwid = await self.is_user_hwid_enabled(account, is_manual_sub=True)
        template = (account.admin.sub_template if account.admin else None) or template_settings.subscription_page_template
        device = request.device
        admitted = await self._authorize_manual_browser_links(
            db, settings, account, request.token, request.agent, request.ip or "", requires_hwid,
            device.hwid, device.os, device.version, device.model,
            profile=user,
        )
        links = await manual_links(admitted, partial(self.fetch_config, db, user, ConfigFormat.links))
        variables = await self.get_format_variables(user)
        announce = self._format_announce(settings, variables)
        if await self._record_legacy_feed(db, request, account):
            announce = "\n".join(filter(None, [legacy_link_notice(settings.response_policy, request.language), announce]))
        body = self._build_subscription_body_payload(user, links, announce, settings, variables, requires_hwid)
        return HTMLResponse(
            render_template(template, body),
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )

    @staticmethod
    async def _record_legacy_feed(db: AsyncSession, request: FeedRequest, account: Subscription) -> bool:
        if request.lookup and request.lookup.matched:
            await request.lookup.record(db, account)
            return True
        return False

    async def _native_feed(
        self, db: AsyncSession, request: FeedRequest, account: Subscription,
        user: SubscriptionWithInbounds, settings: SubSettings, rule: SubRule,
    ) -> Response:
        client_type = rule.target
        port = self._native_delivery(db, request, account, user, settings, rule)
        payload = await deliver_native(
            port, placement=lambda: (settings.header_placement.value, render_is_base64(client_type)),
        )
        if await self._record_legacy_feed(db, request, account) and is_happ(request.agent):
            if user.subscription_url:
                payload.headers["new-url"] = user.subscription_url
            payload.headers["sub-info-text"] = encode_title(_migration_notice(request, settings))
        return Response(content=payload.body, media_type=payload.media_type, headers=payload.headers)

    def _native_delivery(
        self, db: AsyncSession, request: FeedRequest, account: Subscription,
        user: SubscriptionWithInbounds, settings: SubSettings, rule: SubRule,
    ) -> SqlNativeDelivery:
        device = request.device
        return SqlNativeDelivery(
            db, account.uuid, request.agent, ip=request.ip, hwid=device.hwid,
            admit=partial(
                self.admit_subscription_device, db, account, request.token, request.agent, request.ip or "",
                device.hwid, device.os, device.version, device.model, profile=user, target=rule.target,
            ),
            render=partial(self.fetch_config, db, user, rule.target),
            headers=partial(
                self._native_response_headers, user, request.url, settings, rule, rule.target,
                browser_request=accepts_browser_html(request.accept), migration=_migration_notice(request, settings),
            ),
        )

    async def _native_response_headers(
        self, user: SubscriptionWithInbounds, request_url: str, sub_settings: SubSettings,
        rule: SubRule | None, client_type: ConfigFormat | None, *, browser_request: bool, migration: str = "",
    ) -> tuple[dict[str, str], list[str]]:
        inline = sub_settings.disable_sub_template and browser_request
        headers = self.create_response_headers(user, request_url, sub_settings, inline=inline, extra_headers={})
        try:
            headers.update(self._format_subscription_response_headers(
                sub_settings, await self._get_rule_response_header_variables(user, client_type),
            ))
            headers.update(self._format_rule_response_headers(
                rule, await self._get_rule_response_header_variables(user, client_type),
            ))
            headers = self.sanitize_response_headers(headers)
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400)
        if migration:
            add_migration_announcement(headers, migration)
        return self._split_headers_for_placement(headers, sub_settings.header_placement, client_type)

    async def get_format_variables(self, user: SubscriptionWithInbounds) -> dict:
        """Get format variables for URL formatting."""
        sub_settings: SubSettings = await subscription_settings()
        custom_variables = get_effective_custom_variables(user, sub_settings.custom_variables)
        format_variables = setup_format_variables(user, sub_settings.custom_variables)
        format_variables.update({"url": user.subscription_url})
        formatted_title = SubscriptionOperation._format_profile_title(user, format_variables, sub_settings)

        format_variables.update({"PROFILE_TITLE": formatted_title})
        apply_custom_format_variables(format_variables, custom_variables)

        return format_variables

    async def _get_rule_response_header_variables(
        self, user: SubscriptionWithInbounds, client_format: ConfigFormat
    ) -> dict[str, str | int | float]:
        format_variables = await self.get_format_variables(user)
        format_variables.update({"format": client_format.value})
        sub_settings: SubSettings = await subscription_settings()
        apply_custom_format_variables(
            format_variables, get_effective_custom_variables(user, sub_settings.custom_variables)
        )
        return format_variables

    def _build_subscription_body_payload(
        self,
        user: SubscriptionWithInbounds,
        links: list[str],
        formatted_announce: str,
        sub_settings: SubSettings,
        format_variables: dict,
        is_hwid_enabled: bool,
    ) -> dict[str, Any]:
        display = sub_settings.browser_display
        apps = self._make_apps_import_urls(
            sub_settings.applications, format_variables,
            is_hwid_enabled=is_hwid_enabled,
        ) if display.applications else []
        # App import URLs stay hidden when config links are hidden or no links were admitted.
        redact_import_urls(apps, reveal=display.config_links and bool(links))
        return {
            "user": SubscriptionAccessResponse.model_validate(user),
            "browser_display": display,
            "browser_title": format_variables.get("PROFILE_TITLE", "Subscription"),
            "browser_support_url": safe_browser_link(sub_settings.support_url) if display.support_link else None,
            "links": links if display.config_links else [],
            "announce": formatted_announce if display.announcement else "",
            "announce_url": (
                safe_browser_link(self._format_announce_url(sub_settings, format_variables))
                if display.announcement and display.announcement_link else ""
            ),
            "apps": apps,
        }

    def _build_raw_subscription_payload(
        self,
        user: SubscriptionWithInbounds,
        links: list[str],
        formatted_announce: str,
        sub_settings: SubSettings,
        format_variables: dict,
        headers: dict[str, str],
        is_hwid_enabled: bool,
    ) -> dict[str, Any]:
        return {
            "body": self._build_subscription_body_payload(
                user, links, formatted_announce, sub_settings, format_variables, is_hwid_enabled
            ),
            "headers": headers,
        }

    async def user_subscription_raw(
        self,
        db: AsyncSession,
        token: str,
        request_url: str = '',
        user_agent: str = '',
        x_hwid: str | None = None,
        x_device_os: str | None = None,
        x_ver_os: str | None = None,
        x_device_model: str | None = None,
        ip: str = '',
    ):
        sub_settings: SubSettings = await subscription_settings()
        db_user = await self.get_validated_sub(db, token, load_admin_role=True, **self._SUB_CONFIG_LOAD)
        user = await self.validated_subscription(db_user, observe_phase=self._observe_phase)
        await self.reject_blocked_client(db, user_agent)
        is_hwid_enabled = await self.is_user_hwid_enabled(db_user, is_manual_sub=True)

        admitted = await self._authorize_manual_browser_links(
            db, sub_settings, db_user, token, user_agent, ip, is_hwid_enabled,
            x_hwid, x_device_os, x_ver_os, x_device_model,
            profile=user,
        )
        links = await manual_links(admitted, partial(self.fetch_config, db, user, ConfigFormat.links))
        format_variables = await self.get_format_variables(user)
        formatted_announce = self._format_announce(sub_settings, format_variables)
        headers = await self._raw_response_headers(user, request_url, sub_settings)
        return self._build_raw_subscription_payload(
            user, links, formatted_announce, sub_settings, format_variables, headers, is_hwid_enabled,
        )

    async def _raw_response_headers(
        self, user: SubscriptionWithInbounds, request_url: str, settings: SubSettings,
    ) -> dict[str, str]:
        headers = self.create_response_headers(user, request_url, settings)
        try:
            variables = await self._get_rule_response_header_variables(user, ConfigFormat.links)
            headers.update(self._format_subscription_response_headers(settings, variables))
            return self.sanitize_response_headers(headers)
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400)
            return headers

    async def get_subscription_info(
        self, db: AsyncSession, token: str, ip: str | None = None, user_agent: str = ""
    ) -> tuple[SubscriptionAccessResponse, dict]:
        """Retrieves detailed information about the user's subscription."""
        sub_settings: SubSettings = await subscription_settings()
        db_user = await self.get_validated_sub(db, token=token, **self._SUB_INFO_LOAD)
        user = await self.validated_subscription(db_user, observe_phase=self._observe_phase)
        await self.reject_blocked_client(db, user_agent)

        response_headers = self.create_info_response_headers(user, sub_settings)
        try:
            response_headers = self.sanitize_response_headers(response_headers)
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400)
        user_response = SubscriptionAccessResponse.model_validate(db_user)
        user_response.subscription_uuid = db_user.uuid
        user_response.ip = ip

        return user_response, response_headers

    async def get_subscription_apps(
        self,
        db: AsyncSession,
        token: str,
        user_agent: str = "",
        ip: str = "",
        x_hwid: str | None = None,
        x_device_os: str | None = None,
        x_ver_os: str | None = None,
        x_device_model: str | None = None,
    ) -> list[Application]:
        """Return app metadata without bypassing browser configuration admission."""
        db_user = await self.get_validated_sub(
            db, token=token, load_admin_role=True, **self._SUB_CONFIG_LOAD,
        )
        user = await self.validated_subscription(db_user, observe_phase=self._observe_phase)
        await self.reject_blocked_client(db, user_agent)
        sub_settings: SubSettings = await subscription_settings()
        if not sub_settings.browser_display.applications:
            return []

        is_hwid_enabled = await self.is_user_hwid_enabled(db_user, is_manual_sub=True)
        allow_import_urls = await self._authorize_manual_browser_links(
            db, sub_settings, db_user, token, user_agent, ip, is_hwid_enabled,
            x_hwid, x_device_os, x_ver_os, x_device_model,
        )

        variables = await self.get_format_variables(user)
        return self._visible_subscription_apps(sub_settings, variables, is_hwid_enabled, allow_import_urls)

    def _visible_subscription_apps(
        self, settings: SubSettings, variables: dict, requires_hwid: bool, reveal_urls: bool,
    ) -> list[Application]:
        apps = self._make_apps_import_urls(settings.applications, variables, is_hwid_enabled=requires_hwid)
        redact_import_urls(apps, reveal=reveal_urls)
        return apps

    def _make_apps_import_urls(
        self, applications: list[Application], format_variables: dict, *, is_hwid_enabled: bool
    ) -> list[Application]:
        apps_with_updated_urls = []
        for app in applications:
            updated_app = app.model_copy()
            import_url = app.import_url.format_map(format_variables)
            updated_app.import_url = import_url
            if is_hwid_enabled:
                if app.show_when_hwid_enabled:
                    apps_with_updated_urls.append(updated_app)
            else:
                apps_with_updated_urls.append(updated_app)

        return apps_with_updated_urls

    async def user_subscription_headers(
        self,
        db: AsyncSession,
        token: str,
        accept_header: str = "",
        user_agent: str = "",
        request_url: str = "",
    ) -> dict[str, str]:
        """
        Retrieves only the headers for a subscription request, bypassing configuration generation.
        """
        sub_settings: SubSettings = await subscription_settings()
        db_user = await self.get_validated_sub(db, token, load_admin_role=True, **self._SUB_CONFIG_LOAD)
        user = await self.validated_subscription(db_user, observe_phase=self._observe_phase)
        await self.reject_blocked_client(db, user_agent)
        selection = choose_head_delivery(
            accept=accept_header, browser_disabled=sub_settings.disable_sub_template,
            find_client=partial(self.detect_client_rule, user_agent, sub_settings.rules),
        )
        if selection.html:
            return {"content-type": "text/html; charset=utf-8"}
        if selection.rejection:
            await self.raise_error(message=selection.rejection.detail, code=selection.rejection.status)

        return await self._head_delivery_headers(
            user, request_url, sub_settings, selection.client, selection.browser_request,
        )

    async def _head_delivery_headers(
        self, user: SubscriptionWithInbounds, request_url: str, settings: SubSettings,
        rule: SubRule | None, browser_request: bool,
    ) -> dict[str, str]:
        client_type = rule.target if rule else None
        headers, _ = await self._native_response_headers(
            user, request_url, settings, rule, client_type, browser_request=browser_request,
        )
        spec = render_format(client_type)
        if spec is not None:
            headers["content-type"] = spec.media_type
        return headers


    async def get_subscription_usage(
        self,
        db: AsyncSession,
        token: str,
        query: SubscriptionUsageQuery,
        user_agent: str = "",
    ) -> SubscriptionUsageStatsList:
        """Fetches the usage statistics for the user within a specified date range."""
        start, end = await self.validate_dates(query.start, query.end, True)

        db_user = await self.get_validated_sub(
            db,
            token=token,
            load_admin=False,
            load_usage_logs=False,
            load_groups=False,
        )

        await self.reject_blocked_client(db, user_agent)
        return await get_subscription_usages(db, db_user.uuid, start, end, query.period)
