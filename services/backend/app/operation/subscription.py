import re
from datetime import UTC, datetime as dt
from json import dumps as json_dumps
from typing import Any, ClassVar
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import Response
from fastapi.responses import HTMLResponse

from app.db import AsyncSession
from app.db.crud.hwid import get_subscription_hwid_by_value, register_subscription_hwid
from app.db.crud.subscription import get_subscription_usages, subscription_update
from app.db.models import Subscription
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
from app.settings import hwid_settings, subscription_settings
from app.subscription import sub_update_buffer as _sub_update_buffer  # noqa: F401  # registers per-worker flush loop
from app.subscription.response_policy import accepts_browser_html, matches_success_denial
from app.subscription.share import (
    apply_custom_format_variables,
    encode_title,
    generate_subscription,
    get_effective_custom_variables,
    inject_body_placement,
    setup_format_variables,
)
from app.templates import render_template
from app.utils.hwid import resolve_effective_hwid_settings
from app.utils.performance import phase
from config import template_settings

from . import BaseOperation
from .subscription_management import SubscriptionManagementOperation


def _safe_browser_link(value: str) -> str:
    """Only expose operator-provided HTTP links to browser visitors."""
    if not value or '\\' in value or any(char.isspace() or ord(char) < 32 for char in value):
        return ''
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password:
            return ''
    except ValueError:
        return ''
    return value


client_config = {
    ConfigFormat.clash_meta: {
        "config_format": "clash_meta",
        "media_type": "text/yaml",
        "as_base64": False,
        "extension": ".yaml",
    },
    ConfigFormat.clash: {
        "config_format": "clash",
        "media_type": "text/yaml",
        "as_base64": False,
        "extension": ".yaml",
    },
    ConfigFormat.sing_box: {
        "config_format": "sing_box",
        "media_type": "application/json",
        "as_base64": False,
        "extension": ".json",
    },
    ConfigFormat.links_base64: {
        "config_format": "links",
        "media_type": "text/plain",
        "as_base64": True,
        "extension": ".txt",
    },
    ConfigFormat.links: {
        "config_format": "links",
        "media_type": "text/plain",
        "as_base64": False,
        "extension": ".txt",
    },
    ConfigFormat.outline: {
        "config_format": "outline",
        "media_type": "application/json",
        "as_base64": False,
        "extension": ".json",
    },
    ConfigFormat.wireguard: {
        "config_format": "wireguard",
        "media_type": "application/zip",
        "as_base64": False,
        "extension": ".zip",
    },
    ConfigFormat.xray: {
        "config_format": "xray",
        "media_type": "application/json",
        "as_base64": False,
        "extension": ".json",
    },
}


class SubscriptionOperation(BaseOperation):
    async def reject_blocked_client(self, db: AsyncSession, user_agent: str) -> None:
        """Enforce UA-specific denial consistently across public subscription routes.

        User-Agent is spoofable, so this is a delivery policy, not a durable
        revocation of previously issued VPN access on the Node.
        """
        policy = (await subscription_settings()).response_policy
        if matches_success_denial(policy, user_agent):
            await self.raise_error(message="Client blocked by delivery policy", code=403)

    _ENCODED_RULE_RESPONSE_HEADERS: ClassVar[set[str]] = {"announce", "profile-title"}
    _ALWAYS_HTTP_HEADERS: ClassVar[set[str]] = {"content-disposition", "cache-control"}
    _BODY_PLACEMENT_FORMATS: ClassVar[set[ConfigFormat]] = {
        ConfigFormat.links,
        ConfigFormat.links_base64,
        ConfigFormat.clash,
        ConfigFormat.clash_meta,
    }
    _SUB_CONFIG_LOAD: ClassVar[dict[str, bool]] = {
        "load_next_plan": False,
        "load_usage_logs": False,
        "load_groups": False,
        "load_lifetime_used_traffic": True,
    }
    _SUB_INFO_LOAD: ClassVar[dict[str, bool]] = {
        "load_next_plan": True,
        "load_usage_logs": False,
        "load_groups": True,
        "load_lifetime_used_traffic": True,
    }

    @staticmethod
    async def validated_subscription(db_user: Subscription) -> SubscriptionWithInbounds:
        with phase("subscription.user_model"):
            # Validate the ORM snapshot without lazy database access.
            # No alternate `id` or numeric identity exists for subscriptions.
            user = SubscriptionWithInbounds.model_validate(db_user.__dict__)
            user.subscription_uuid = db_user.uuid
        with phase("subscription.inbounds"):
            user.inbounds = await db_user.inbounds()
        user.expire = db_user.expire
        user.lifetime_used_traffic = db_user.lifetime_used_traffic
        # Reuse the loaded subscription's committed UUID/nonce. No second
        # connection is opened to derive this private access token.
        user.subscription_url = await SubscriptionManagementOperation.generate_subscription_url(user, db_user)

        return user

    @staticmethod
    async def detect_client_type(user_agent: str, rules: list[SubRule]) -> ConfigFormat | None:
        """Detect the appropriate client configuration based on the user agent."""
        for rule in rules:
            if re.match(rule.pattern, user_agent):
                return rule.target

    @staticmethod
    def detect_client_rule(user_agent: str, rules: list[SubRule]) -> SubRule | None:
        """Return the first matching subscription rule for the provided user agent."""
        for rule in rules:
            if re.match(rule.pattern, user_agent):
                return rule
        return None

    @staticmethod
    def _format_profile_title(user: SubscriptionWithInbounds, format_variables: dict, sub_settings: SubSettings) -> str:
        """Format profile title with dynamic variables, falling back to default if needed."""
        # Prefer admin's profile_title over subscription settings
        profile_title = (
            getattr(user.admin, "profile_title", None) if user.admin else None
        ) or sub_settings.profile_title

        if not profile_title:
            return "Subscription"

        try:
            return profile_title.format_map(format_variables)
        except ValueError, KeyError:
            # Invalid format string, return original title
            return profile_title

    @staticmethod
    def _format_announce(sub_settings: SubSettings, format_variables: dict) -> str:
        """Format announcement text with dynamic variables, falling back to raw text if needed."""
        if not sub_settings.announce:
            return ""

        try:
            return sub_settings.announce.format_map(format_variables)
        except ValueError, KeyError:
            return sub_settings.announce

    @staticmethod
    def _format_announce_url(sub_settings: SubSettings, format_variables: dict) -> str:
        """Format announcement URL with dynamic variables, falling back to raw URL if needed."""
        if not sub_settings.announce_url:
            return ""

        try:
            return sub_settings.announce_url.format_map(format_variables)
        except ValueError, KeyError:
            return sub_settings.announce_url

    @staticmethod
    def create_response_headers(
        user: SubscriptionWithInbounds,
        request_url: str,
        sub_settings: SubSettings,
        inline: bool = False,
        extra_headers: dict[str, str] | None = None,
        extension: str = "",
    ) -> dict:
        """Create response headers for subscription responses, including user subscription info."""
        # Generate user subscription info
        user_info = {"upload": 0, "download": user.used_traffic, "total": 0, "expire": 0}

        if user.data_limit:
            user_info["total"] = user.data_limit

        if user.expire:
            user_info["expire"] = int(user.expire.timestamp())

        # Format profile title with dynamic variables
        custom_variables = get_effective_custom_variables(user, sub_settings.custom_variables)
        format_variables = setup_format_variables(user, sub_settings.custom_variables)
        format_variables.update({"url": request_url})
        formatted_title = SubscriptionOperation._format_profile_title(user, format_variables, sub_settings)
        format_variables.update({"PROFILE_TITLE": formatted_title})
        apply_custom_format_variables(format_variables, custom_variables)
        formatted_announce = SubscriptionOperation._format_announce(sub_settings, format_variables)
        formatted_announce_url = SubscriptionOperation._format_announce_url(sub_settings, format_variables)

        # Prefer admin's support_url over subscription settings
        support_url = (getattr(user.admin, "support_url", None) if user.admin else None) or sub_settings.support_url

        # Use 'inline' for browser viewing, 'attachment' for download
        disposition = "inline" if inline else "attachment"

        headers = {
            "content-disposition": f'{disposition}; filename="{user.uuid}{extension}"',
            "profile-web-page-url": request_url,
            "support-url": support_url,
            "profile-title": encode_title(formatted_title),
            "profile-update-interval": str(sub_settings.update_interval),
            "subscription-userinfo": "; ".join(f"{key}={val}" for key, val in user_info.items()),
            "announce": encode_title(formatted_announce),
            "announce-url": formatted_announce_url,
        }
        if extra_headers:
            headers.update(extra_headers)
        headers["Cache-Control"] = "no-store"
        return headers

    @classmethod
    def _format_rule_response_headers(
        cls, rule: SubRule | None, format_variables: dict[str, str | int | float]
    ) -> dict[str, str]:
        if not rule or not rule.response_headers:
            return {}

        headers: dict[str, str] = {}
        for raw_name, raw_value in rule.response_headers.items():
            header_name = str(raw_name).strip()
            if not header_name or raw_value is None:
                continue

            formatted_value = cls._stringify_rule_header_value(raw_value, format_variables)
            if not formatted_value:
                continue

            if header_name.lower() in cls._ENCODED_RULE_RESPONSE_HEADERS:
                formatted_value = encode_title(formatted_value)

            headers[header_name] = formatted_value

        return headers

    @classmethod
    def _format_subscription_response_headers(
        cls, sub_settings: SubSettings, format_variables: dict[str, str | int | float]
    ) -> dict[str, str]:
        if not sub_settings.response_headers:
            return {}

        headers: dict[str, str] = {}
        for raw_name, raw_value in sub_settings.response_headers.items():
            header_name = str(raw_name).strip()
            if not header_name or raw_value is None:
                continue

            formatted_value = cls._stringify_rule_header_value(raw_value, format_variables)
            if not formatted_value:
                continue

            if header_name.lower() in cls._ENCODED_RULE_RESPONSE_HEADERS:
                formatted_value = encode_title(formatted_value)

            headers[header_name] = formatted_value

        return headers

    @classmethod
    def _split_headers_for_placement(
        cls,
        headers: dict[str, str],
        placement: HeaderPlacement,
        client_type: ConfigFormat | None,
    ) -> tuple[dict[str, str], list[str]]:
        """Split response headers into (still-HTTP headers, body comment lines) per placement setting."""
        if placement == HeaderPlacement.header or client_type not in cls._BODY_PLACEMENT_FORMATS:
            return headers, []

        http_headers: dict[str, str] = {}
        body_lines: list[str] = []
        for key, value in headers.items():
            if key.lower() in cls._ALWAYS_HTTP_HEADERS:
                http_headers[key] = value
            else:
                body_lines.append(f"#{key}: {value}")
        return http_headers, body_lines

    @staticmethod
    def _stringify_rule_header_value(value: Any, format_variables: dict[str, str | int | float]) -> str:
        if isinstance(value, str):
            header_value = value.strip()
            if not header_value:
                return ""
            try:
                return header_value.format_map(format_variables)
            except ValueError, KeyError:
                return header_value

        if isinstance(value, (dict, list, tuple, bool, int, float)):
            return json_dumps(value, ensure_ascii=False, separators=(",", ":"))

        return str(value).strip()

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

    async def fetch_config(self, user: SubscriptionWithInbounds, client_type: ConfigFormat) -> tuple[str | bytes, str]:
        # Get client configuration
        config = client_config.get(client_type, {})
        sub_settings = await subscription_settings()
        randomize_order = sub_settings.randomize_order

        # Generate subscription content
        return (
            await generate_subscription(
                user=user,
                config_format=config.get("config_format", ""),
                as_base64=config.get("as_base64", ""),
                randomize_order=randomize_order,
            ),
            config["media_type"],
        )

    @staticmethod
    def is_hwid_enabled(
        global_hwid_conf: HWIDSettings,
        effective_hwid_conf: HWIDSettings | None,
        user_hwid_limit: int | None,
        *,
        is_manual_sub: bool = False,
    ) -> bool:
        if effective_hwid_conf is None or not effective_hwid_conf.enabled:
            return False

        # An explicit hwid_limit of 0 opts the user out of HWID entirely, even under a
        # forced global/role policy. None is distinct: it falls back to forced/fallback.
        if user_hwid_limit == 0:
            return False

        effective_limit = SubscriptionOperation.resolve_subscription_hwid_limit(
            user_hwid_limit,
            effective_hwid_conf,
        )
        forced = effective_hwid_conf.forced
        if is_manual_sub and not global_hwid_conf.require_hwid_for_manual_sub:
            forced = False

        return forced or (effective_limit is not None and effective_limit > 0)

    @staticmethod
    def resolve_subscription_hwid_limit(
        user_hwid_limit: int | None,
        effective_hwid_conf: HWIDSettings | None,
    ) -> int | None:
        if user_hwid_limit is not None:
            return user_hwid_limit
        if effective_hwid_conf is None or not effective_hwid_conf.enabled:
            return None
        return effective_hwid_conf.fallback_limit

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
    ):
        global_hwid_conf: HWIDSettings = await hwid_settings()
        effective_hwid_conf = resolve_effective_hwid_settings(global_hwid_conf, role_hwid_settings)

        # The effective positive device cap is strict: without an HWID there
        # is no safe way to count devices, so a client cannot bypass the cap
        # by omitting the header or requesting an explicit manual format.
        # `forced` also requires the header without a numeric cap; explicit
        # subscription limit 0 remains the opt-out.
        if effective_hwid_conf is None or not effective_hwid_conf.enabled or user_hwid_limit == 0:
            return

        forced = effective_hwid_conf.forced
        if is_manual_sub and not global_hwid_conf.require_hwid_for_manual_sub:
            forced = False

        limit = self.resolve_subscription_hwid_limit(user_hwid_limit, effective_hwid_conf)

        if not x_hwid:
            if forced or (limit is not None and limit > 0):
                await self.raise_error(message="HWID header required", code=403)
            return

        existing_hwid = await get_subscription_hwid_by_value(db, subscription_uuid, x_hwid)
        if existing_hwid:
            last_used = existing_hwid.last_used_at
            if last_used is not None and last_used.tzinfo is None:
                last_used = last_used.replace(tzinfo=UTC)
            if last_used is not None and (dt.now(UTC) - last_used).total_seconds() < 300:
                # Metadata updates must not be swallowed by the 5-minute
                # last-used debounce: forward them as device.updated events.
                incoming = (x_device_os, x_ver_os, x_device_model)
                stored = (existing_hwid.device_os, existing_hwid.os_version, existing_hwid.device_model)
                if all(value is None or value == previous for value, previous in zip(incoming, stored)):
                    return

        if not await register_subscription_hwid(db, subscription_uuid, x_hwid, x_device_os, x_ver_os, x_device_model, limit=limit):
            await self.raise_error(message="Device limit reached", code=403)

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
    ) -> None:
        """Enforce the per-subscription HWID policy before serving configuration.

        Commercial authorization is performed by get_validated_sub beforehand.
        """
        await self.validate_and_register_hwid(
            db, db_user.uuid, db_user.hwid_limit,
            db_user.admin.role.hwid if db_user.admin and db_user.admin.role else None,
            x_hwid, x_device_os, x_ver_os, x_device_model,
            is_manual_sub=manual,
        )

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
        if not (sub_settings.allow_browser_config and sub_settings.browser_display.config_links):
            return False
        return not is_hwid_enabled or bool(hwid)

    async def user_subscription(
        self,
        db: AsyncSession,
        token: str,
        accept_header: str = "",
        user_agent: str = "",
        ip: str | None = None,
        request_url: str = "",
        x_hwid: str | None = None,
        x_device_os: str | None = None,
        x_ver_os: str | None = None,
        x_device_model: str | None = None,
    ):
        """
        Provides a subscription link based on the user agent (Clash, V2Ray, etc.).
        """
        sub_settings: SubSettings = await subscription_settings()
        matched_rule = self.detect_client_rule(user_agent, sub_settings.rules)
        wireguard_fast = (
            not accepts_browser_html(accept_header)
            and matched_rule is not None
            and matched_rule.target == ConfigFormat.wireguard
        )
        with phase("subscription.user_lookup"):
            db_user = await self.get_validated_sub(
                db, token, load_admin_role=True, wireguard_fast=wireguard_fast, **self._SUB_CONFIG_LOAD
            )
        user = await self.validated_subscription(db_user)
        await self.reject_blocked_client(db, user_agent)
        is_browser_request = accepts_browser_html(accept_header)
        is_subscription_page_request = is_browser_request and not sub_settings.disable_sub_template
        if is_subscription_page_request:
            is_hwid_enabled = await self.is_user_hwid_enabled(db_user, is_manual_sub=True)
            template = (
                db_user.admin.sub_template
                if db_user.admin and db_user.admin.sub_template
                else template_settings.subscription_page_template
            )
            is_allow_browser_config = await self.allow_browser_links(
                db, sub_settings, is_hwid_enabled, x_hwid,
            )
            links = []
            if is_allow_browser_config:
                await self.admit_subscription_device(
                    db, db_user, token, user_agent, ip or '',
                    x_hwid, x_device_os, x_ver_os, x_device_model,
                    manual=True,
                )
                conf, media_type = await self.fetch_config(
                    user,
                    ConfigFormat.links,
                )
                links = conf.splitlines()

            format_variables = await self.get_format_variables(user)
            formatted_announce = self._format_announce(sub_settings, format_variables)

            return HTMLResponse(
                render_template(
                    template,
                    self._build_subscription_body_payload(
                        user, links, formatted_announce, sub_settings, format_variables, is_hwid_enabled
                    ),
                ),
                headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'},
            )
        else:
            # Reject unsupported clients before registering the HWID, so they never use up a device slot
            client_type = matched_rule.target if matched_rule else None
            if client_type == ConfigFormat.block or not client_type:
                await self.raise_error(message="Client not supported", code=406)
            await self.admit_subscription_device(
                db, db_user, token, user_agent, ip or '',
                x_hwid, x_device_os, x_ver_os, x_device_model,
            )

            # Update user subscription info
            await subscription_update(db, db_user.uuid, user_agent, ip=ip, hwid=x_hwid)
            with phase("subscription.render"):
                conf, media_type = await self.fetch_config(user, client_type)

            # If disable_sub_template is True and it's a browser request, use inline to view instead of download
            inline_view = sub_settings.disable_sub_template and is_browser_request
            response_headers = self.create_response_headers(
                user,
                request_url,
                sub_settings,
                inline=inline_view,
                extra_headers={},
            )
            try:
                response_headers.update(
                    self._format_subscription_response_headers(
                        sub_settings, await self._get_rule_response_header_variables(user, client_type)
                    )
                )
                response_headers.update(
                    self._format_rule_response_headers(
                        matched_rule, await self._get_rule_response_header_variables(user, client_type)
                    )
                )
                response_headers = self.sanitize_response_headers(response_headers)
            except ValueError as exc:
                await self.raise_error(message=str(exc), code=400)

            response_headers, body_lines = self._split_headers_for_placement(
                response_headers, sub_settings.header_placement, client_type
            )
            if body_lines:
                conf = inject_body_placement(
                    conf,
                    body_lines,
                    sub_settings.header_placement.value,
                    client_config.get(client_type, {}).get("as_base64", False),
                )

        # Create response with appropriate headers
        return Response(content=conf, media_type=media_type, headers=response_headers)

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

    async def user_subscription_with_client_type(
        self,
        db: AsyncSession,
        token: str,
        client_type: ConfigFormat,
        request_url: str = "",
        user_agent: str = "",
        x_hwid: str | None = None,
        x_device_os: str | None = None,
        x_ver_os: str | None = None,
        x_device_model: str | None = None,
        ip: str = '',
    ):
        """Provides a subscription link based on the specified client type (e.g., Clash, V2Ray)."""
        sub_settings: SubSettings = await subscription_settings()
        with phase("subscription.user_lookup"):
            db_user = await self.get_validated_sub(
                db,
                token=token,
                load_admin_role=True,
                wireguard_fast=client_type == ConfigFormat.wireguard,
                **self._SUB_CONFIG_LOAD,
            )
        user = await self.validated_subscription(db_user)
        await self.reject_blocked_client(db, user_agent)
        if client_type == ConfigFormat.block or not getattr(sub_settings.manual_sub_request, client_type.value, False):
            await self.raise_error(message="Client not supported", code=406)

        await self.admit_subscription_device(
            db, db_user, token, user_agent, ip,
            x_hwid, x_device_os, x_ver_os, x_device_model, manual=True,
        )

        response_headers = self.create_response_headers(
            user, request_url, sub_settings, extension=client_config.get(client_type, {}).get("extension", "")
        )
        try:
            response_headers.update(
                self._format_subscription_response_headers(
                    sub_settings, await self._get_rule_response_header_variables(user, client_type)
                )
            )
            response_headers = self.sanitize_response_headers(response_headers)
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400)
        with phase("subscription.render"):
            conf, media_type = await self.fetch_config(user, client_type)

        response_headers, body_lines = self._split_headers_for_placement(
            response_headers, sub_settings.header_placement, client_type
        )
        if body_lines:
            conf = inject_body_placement(
                conf,
                body_lines,
                sub_settings.header_placement.value,
                client_config.get(client_type, {}).get("as_base64", False),
            )

        # Create response headers
        return Response(content=conf, media_type=media_type, headers=response_headers)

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
        if not display.config_links or not links:
            # App import buttons contain the subscription URL; hiding links or
            # withholding admission must hide these alternative import paths.
            for app in apps:
                app.import_url = ''
        return {
            "user": SubscriptionAccessResponse.model_validate(user),
            "browser_display": display,
            "browser_title": format_variables.get("PROFILE_TITLE", "Subscription"),
            "browser_support_url": _safe_browser_link(sub_settings.support_url) if display.support_link else None,
            "links": links if display.config_links else [],
            "announce": formatted_announce if display.announcement else "",
            "announce_url": (
                _safe_browser_link(self._format_announce_url(sub_settings, format_variables))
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
        user = await self.validated_subscription(db_user)
        await self.reject_blocked_client(db, user_agent)
        is_hwid_enabled = await self.is_user_hwid_enabled(db_user, is_manual_sub=True)

        links = []
        if await self.allow_browser_links(db, sub_settings, is_hwid_enabled, x_hwid):
            await self.admit_subscription_device(
                db, db_user, token, user_agent, ip,
                x_hwid, x_device_os, x_ver_os, x_device_model, manual=True,
            )
            conf, _ = await self.fetch_config(user, ConfigFormat.links)
            links = conf.splitlines()
        format_variables = await self.get_format_variables(user)
        formatted_announce = self._format_announce(sub_settings, format_variables)
        response_headers = self.create_response_headers(user, request_url, sub_settings)
        try:
            response_headers.update(
                self._format_subscription_response_headers(
                    sub_settings, await self._get_rule_response_header_variables(user, ConfigFormat.links)
                )
            )
            response_headers = self.sanitize_response_headers(response_headers)
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400)

        return self._build_raw_subscription_payload(
            user,
            links,
            formatted_announce,
            sub_settings,
            format_variables,
            response_headers,
            is_hwid_enabled,
        )

    async def user_subscription_by_user(
        self,
        db_user: Subscription,
        client_type: ConfigFormat,
        request_url: str = "",
    ):
        if client_type == ConfigFormat.block:
            await self.raise_error(message="Client not supported", code=406)

        sub_settings: SubSettings = await subscription_settings()
        user = await self.validated_subscription(db_user)

        response_headers = self.create_response_headers(
            user, request_url, sub_settings, extension=client_config.get(client_type, {}).get("extension", "")
        )
        try:
            response_headers.update(
                self._format_subscription_response_headers(
                    sub_settings, await self._get_rule_response_header_variables(user, client_type)
                )
            )
            response_headers = self.sanitize_response_headers(response_headers)
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400)
        conf, media_type = await self.fetch_config(user, client_type)

        response_headers, body_lines = self._split_headers_for_placement(
            response_headers, sub_settings.header_placement, client_type
        )
        if body_lines:
            conf = inject_body_placement(
                conf,
                body_lines,
                sub_settings.header_placement.value,
                client_config.get(client_type, {}).get("as_base64", False),
            )

        return Response(content=conf, media_type=media_type, headers=response_headers)

    async def get_subscription_info(
        self, db: AsyncSession, token: str, ip: str | None = None, user_agent: str = ""
    ) -> tuple[SubscriptionAccessResponse, dict]:
        """Retrieves detailed information about the user's subscription."""
        sub_settings: SubSettings = await subscription_settings()
        db_user = await self.get_validated_sub(db, token=token, **self._SUB_INFO_LOAD)
        user = await self.validated_subscription(db_user)
        await self.reject_blocked_client(db, user_agent)

        response_headers = self.create_info_response_headers(user, sub_settings)
        try:
            response_headers = self.sanitize_response_headers(response_headers)
        except ValueError as exc:
            await self.raise_error(message=str(exc), code=400)
        user_response = SubscriptionAccessResponse.model_validate(db_user)
        user_response.subscription_uuid = UUID(token.split(".", 1)[0])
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
        user = await self.validated_subscription(db_user)
        await self.reject_blocked_client(db, user_agent)
        sub_settings: SubSettings = await subscription_settings()
        if not sub_settings.browser_display.applications:
            return []

        is_hwid_enabled = await self.is_user_hwid_enabled(db_user, is_manual_sub=True)
        allow_import_urls = await self.allow_browser_links(
            db, sub_settings, is_hwid_enabled, x_hwid,
        )
        if allow_import_urls:
            await self.admit_subscription_device(
                db, db_user, token, user_agent, ip,
                x_hwid, x_device_os, x_ver_os, x_device_model,
                manual=True,
            )

        format_variables = await self.get_format_variables(user)
        applications = self._make_apps_import_urls(
            sub_settings.applications,
            format_variables,
            is_hwid_enabled=is_hwid_enabled,
        )
        if not allow_import_urls:
            for application in applications:
                application.import_url = ""
        return applications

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
        user = await self.validated_subscription(db_user)
        await self.reject_blocked_client(db, user_agent)
        is_browser_request = accepts_browser_html(accept_header)
        is_subscription_page_request = is_browser_request and not sub_settings.disable_sub_template
        if is_subscription_page_request:
            response_headers = {
                "content-type": "text/html; charset=utf-8",
            }
        else:
            matched_rule = self.detect_client_rule(user_agent, sub_settings.rules)
            client_type = matched_rule.target if matched_rule else None
            if client_type == ConfigFormat.block or not client_type:
                await self.raise_error(message="Client not supported", code=406)

            # If disable_sub_template is True and it's a browser request, use inline to view instead of download
            inline_view = sub_settings.disable_sub_template and is_browser_request
            response_headers = self.create_response_headers(
                user,
                request_url,
                sub_settings,
                inline=inline_view,
                extra_headers={},
            )
            try:
                response_headers.update(
                    self._format_subscription_response_headers(
                        sub_settings, await self._get_rule_response_header_variables(user, client_type)
                    )
                )
                response_headers.update(
                    self._format_rule_response_headers(
                        matched_rule, await self._get_rule_response_header_variables(user, client_type)
                    )
                )
                response_headers = self.sanitize_response_headers(response_headers)
            except ValueError as exc:
                await self.raise_error(message=str(exc), code=400)

            response_headers, _ = self._split_headers_for_placement(
                response_headers, sub_settings.header_placement, client_type
            )

            config = client_config.get(client_type, {})
            if "media_type" in config:
                response_headers["content-type"] = config["media_type"]

        return response_headers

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
            load_next_plan=False,
            load_usage_logs=False,
            load_groups=False,
        )

        await self.reject_blocked_client(db, user_agent)
        return await get_subscription_usages(db, db_user.uuid, start, end, query.period)
