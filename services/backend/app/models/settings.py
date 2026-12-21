import re
from enum import Enum, StrEnum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema

from app.models.proxy import ShadowsocksMethods
from app.models.subscription_response_policy import ResponsePolicy, ResponseRule

from .notification_enable import NotificationEnable
from .validators import ProxyValidator

BUILTIN_FORMAT_VARIABLES = {
    "SERVER_IP",
    "SERVER_IPV6",
    "SUBSCRIPTION_UUID",
    "DATA_USAGE",
    "DATA_LIMIT",
    "DATA_LEFT",
    "DAYS_LEFT",
    "EXPIRE_DATE",
    "JALALI_EXPIRE_DATE",
    "TIME_LEFT",
    "STATUS_EMOJI",
    "USAGE_PERCENTAGE",
    "ADMIN_USERNAME",
    "PROFILE_TITLE",
    "PROTOCOL",
    "TRANSPORT",
    "url",
    "format",
}
BUILTIN_CUSTOM_VARIABLE_KEYS = {variable.upper() for variable in BUILTIN_FORMAT_VARIABLES}


class WebhookInfo(BaseModel):
    url: str
    secret: str


class Webhook(BaseModel):
    enable: bool = Field(default=False)
    webhooks: list[WebhookInfo] = Field(default=[])
    days_left: list[int] = Field(default=[])
    usage_percent: list[int] = Field(default=[])
    timeout: int = Field(gt=0)
    recurrent: int = Field(gt=0)
    proxy_url: str | None = Field(default=None)

    @field_validator("proxy_url", mode="before")
    @classmethod
    def validate_proxy_url(cls, v):
        return ProxyValidator.validate_proxy_url(v)

    @model_validator(mode="after")
    def check_enable_requires_webhookinfo(self):
        if self.enable and (not self.webhooks or len(self.webhooks) == 0):
            raise ValueError("Webhook cannot be enabled without at least one WebhookInfo.")
        return self


class ConfigFormat(str, Enum):
    links = "links"
    links_base64 = "links_base64"
    xray = "xray"
    wireguard = "wireguard"
    sing_box = "sing_box"
    clash = "clash"
    clash_meta = "clash_meta"
    outline = "outline"
    block = "block"


class HeaderPlacement(StrEnum):
    header = "header"
    body_start = "body_start"
    body_end = "body_end"


class SubRule(BaseModel):
    pattern: str
    target: ConfigFormat
    response_headers: dict[str, Any] = Field(default_factory=dict)
    name: str = Field(default="", max_length=80)
    patterns: list[str] = Field(default_factory=list, max_length=32)
    responses: list[ResponseRule] = Field(default_factory=list, max_length=32)
    blocked: bool = False

    @model_validator(mode="after")
    def validate_client(self):
        for pattern in [self.pattern, *self.patterns]:
            try:
                re.compile(pattern)
            except re.error as error:
                raise ValueError("Invalid client pattern") from error
        if len({r.reason for r in self.responses}) != len(self.responses):
            raise ValueError("Duplicate response for client")
        return self

    def matches(self, agent: str) -> bool:
        return any(re.match(pattern, agent) for pattern in [self.pattern, *self.patterns])



class Platform(StrEnum):
    ANDROID = "android"
    IOS = "ios"
    WINDOWS = "windows"
    MACOS = "macos"
    LINUX = "linux"
    APPLETV = "appletv"
    ANDROIDTV = "androidtv"


class Language(StrEnum):
    FA = "fa"
    EN = "en"
    RU = "ru"
    ZH = "zh"


class DownloadLink(BaseModel):
    name: str = Field(max_length=64)
    url: str
    language: Language


class Application(BaseModel):
    name: str = Field(max_length=32)
    icon_url: str = Field(default="", max_length=512)
    import_url: str = Field(default="", max_length=256)
    description: dict[Language, str] = Field(default_factory=dict)
    recommended: bool = Field(False)
    show_when_hwid_enabled: bool = Field(False)
    platform: Platform
    download_links: list[DownloadLink]

    @field_validator("import_url")
    @classmethod
    def validate_import_url(cls, v: str) -> str:
        """Validate import_url contains {url} if not empty."""
        if v and "{url}" not in v:
            raise ValueError("import_url must contain {url} placeholder for URL replacement")
        return v


class CustomVariable(BaseModel):
    key: str = Field(max_length=64)
    value: str = Field(default="", max_length=512)

    @field_validator("key", mode="before")
    @classmethod
    def normalize_key(cls, value):
        if not isinstance(value, str):
            raise TypeError("Variable key must be a string")
        value = value.strip()
        if value.startswith("{") and value.endswith("}"):
            value = value[1:-1].strip()
        return value.upper()

    @field_validator("key")
    @classmethod
    def validate_key(cls, value: str) -> str:
        if not re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", value):
            raise ValueError("Variable key must use uppercase letters, numbers, and underscores")
        return value

    @field_validator("value")
    @classmethod
    def validate_value_format(cls, value: str) -> str:
        try:
            value.format_map({key: "" for key in BUILTIN_FORMAT_VARIABLES})
        except ValueError:
            raise ValueError("Invalid formatting variables")
        except KeyError:
            pass
        return value


def validate_custom_variables(value: list[CustomVariable]) -> list[CustomVariable]:
    seen: set[str] = set()
    for variable in value:
        if variable.key.upper() in BUILTIN_CUSTOM_VARIABLE_KEYS:
            raise ValueError(f"Custom variable {variable.key} conflicts with a built-in variable")
        if variable.key in seen:
            raise ValueError(f"Duplicate custom variable {variable.key}")
        seen.add(variable.key)
    return value


class BrowserDisplay(BaseModel):
    """Optional public browser-page presentation; never grants access."""

    subscription_id: bool = True
    status: bool = True
    traffic_limit: bool = True
    traffic_used: bool = True
    expiry: bool = True
    announcement: bool = True
    announcement_link: bool = True
    applications: bool = True
    config_links: bool = True
    profile_title: bool = False
    support_link: bool = False


class DeviceEventSettings(BaseModel):
    model_config = ConfigDict(extra='forbid')
    webhook_enabled: bool = False
    webhook_url: str | None = Field(default=None, max_length=2048)
    # Internal receivers require an explicit operator opt-in in the Webhooks UI.
    allow_private_network: bool = False


class CommercialAccessWebhookSettings(BaseModel):
    model_config = ConfigDict(extra='forbid')
    enabled: bool = False
    webhook_url: str | None = Field(default=None, max_length=2048)
    timeout_seconds: int = Field(default=4, ge=1, le=10)
    allow_private_network: bool = False


class AdminSubscriptionSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    commercial_access_webhook: CommercialAccessWebhookSettings = Field(default_factory=CommercialAccessWebhookSettings)
    device_events: DeviceEventSettings = Field(default_factory=DeviceEventSettings)


class Subscription(BaseModel):
    url_prefix: str = Field(default="")
    update_interval: int = Field(default=12)
    support_url: str = Field(default="https://t.me/")
    profile_title: str = Field(default="Subscription")
    # only supported by v2RayTun and Happ apps
    announce: str = Field(default="", max_length=128)
    announce_url: str = Field(default="")
    response_headers: dict[str, Any] = Field(default_factory=dict)
    header_placement: HeaderPlacement = Field(default=HeaderPlacement.header)
    # Rules To Seperate Clients And Send Config As Needed
    client_editor_version: int = Field(default=1, ge=1, le=2)
    rules: list[SubRule]
    applications: list[Application] = Field(default_factory=list)
    allow_browser_config: bool = Field(default=True)
    browser_display: BrowserDisplay = Field(default_factory=BrowserDisplay)
    response_policy: ResponsePolicy = Field(default_factory=ResponsePolicy)
    disable_sub_template: bool = Field(default=False)
    randomize_order: bool = Field(default=False)
    custom_variables: list[CustomVariable] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_client_responses(self):
        for rule in self.rules:
            self.response_policy.validate_references(rule.responses)
        return self

    @field_validator("url_prefix")
    @classmethod
    def validate_url_prefix(cls, v: str) -> str:
        return v.strip("/")

    @field_validator("custom_variables")
    @classmethod
    def validate_custom_variables(cls, value: list[CustomVariable]) -> list[CustomVariable]:
        return validate_custom_variables(value)

    @field_validator("applications")
    @classmethod
    def validate_recommended_apps(cls, v: list[Application]) -> list[Application]:
        """Validate that each platform has at most one recommended app per subscription type."""
        platform_recommended = {}

        for app in v:
            if app.recommended:
                recommendation_key = (app.platform, app.show_when_hwid_enabled)
                if recommendation_key in platform_recommended:
                    subscription_type = "device-bound" if app.show_when_hwid_enabled else "standard"
                    raise ValueError(
                        f"Multiple recommended {subscription_type} applications found for platform '{app.platform}'."
                    )
                platform_recommended[recommendation_key] = app.name

        return v


class DevicePolicySettings(BaseModel):
    enabled: bool = Field(default=True)
    forced: bool = Field(default=False)
    require_hwid_for_manual_sub: bool = Field(default=False)
    fallback_limit: int | None = Field(default=None, ge=0)
    min_limit: int | None = Field(default=None, ge=0)
    max_limit: int | None = Field(default=None, ge=0)


class HWIDSettings(DevicePolicySettings):
    wireguard_device_limit: int = Field(default=4, ge=1, strict=True)


class OnHoldTimeoutAction(StrEnum):
    activate = "activate"
    disable = "disable"
    delete = "delete"


class General(BaseModel):
    default_method: ShadowsocksMethods = Field(default=ShadowsocksMethods.CHACHA20_POLY1305)
    on_hold_timeout_action: OnHoldTimeoutAction = Field(default=OnHoldTimeoutAction.activate)
    custom_variables: list[CustomVariable] | None = Field(default=None)

    @field_validator("custom_variables")
    @classmethod
    def validate_custom_variables(cls, value: list[CustomVariable] | None) -> list[CustomVariable] | None:
        if value is None:
            return None
        return validate_custom_variables(value)


class GeneralSettingsUpdate(General):
    # Parse legacy clients exactly as before; the use case explicitly returns 410.
    custom_variables: SkipJsonSchema[list[CustomVariable] | None] = Field(default=None)


class TrafficAccountingSettings(BaseModel):
    """Technical quota accounting, independent of commercial tariff ownership."""

    model_config = ConfigDict(extra="forbid")
    enabled: bool = Field(strict=True)


class SettingsSchema(BaseModel):
    webhook: Webhook | None = Field(default=None)
    notification_enable: NotificationEnable | None = Field(default=None)
    subscription: Subscription | None = Field(default=None)
    hwid: HWIDSettings | None = Field(default=None)
    general: General | None = Field(default=None)

    model_config = ConfigDict(from_attributes=True)


class SettingsUpdate(SettingsSchema):
    """General settings write contract; legacy fields are still parsed to report 410."""

    subscription: SkipJsonSchema[Subscription | None] = Field(default=None)
    hwid: SkipJsonSchema[HWIDSettings | None] = Field(default=None)
    general: GeneralSettingsUpdate | None = Field(default=None)
