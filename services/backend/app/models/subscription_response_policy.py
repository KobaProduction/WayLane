"""Validation contracts for subscription access/response presentation."""

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Locale = Literal["ru", "en", "fa", "zh"]
Mode = Literal["http_error", "notice_200"]
Match = Literal["contains", "prefix", "exact"]

KNOWN_REASONS = frozenset({
    "client_blocked", "commercial_denied", "invalid_link", "device_limit",
    "hwid_required", "unsupported_client", "rate_limited", "access_denied",
    "payment_required", "subscription_expired", "traffic_limit",
})
HEADER_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9-]{0,63}$")
RESERVED_RESPONSE_HEADERS = frozenset({
    "announce", "subscription-userinfo", "cache-control", "content-type",
    "content-length", "content-encoding", "content-disposition", "connection",
    "transfer-encoding", "authorization", "proxy-authorization", "cookie",
    "set-cookie", "www-authenticate", "location", "host", "server", "date",
    "x-content-type-options", "content-security-policy",
})


class Notice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=256)
    lines: list[str] = Field(min_length=1, max_length=8)

    @model_validator(mode="after")
    def check_lines(self):
        if not self.title.strip() or any(not item.strip() or len(item) > 256 for item in self.lines):
            raise ValueError("Each notice title/line must contain 1–256 nonblank characters")
        return self


class ResponseRule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    name: str = Field(min_length=1, max_length=80)
    ua_match: Match = "contains"
    ua_value: str = Field(default="", max_length=128)
    reason: str = Field(min_length=1, max_length=80)
    mode: Mode = "http_error"
    active: bool = True
    response_headers: dict[str, str] = Field(default_factory=dict, max_length=16)

    @field_validator("response_headers")
    @classmethod
    def validate_headers(cls, headers: dict[str, str]) -> dict[str, str]:
        names: set[str] = set()
        for name, value in headers.items():
            lowered = name.casefold()
            if (
                not HEADER_NAME.fullmatch(name)
                or lowered in RESERVED_RESPONSE_HEADERS
                or lowered.startswith(("proxy-", "x-forwarded-", "x-accel-", "access-control-"))
                or lowered in names
            ):
                raise ValueError("Unsafe or duplicate response header name")
            if (
                not value.strip() or len(value) > 256
                or any(ord(char) < 32 or ord(char) > 126 for char in value)
                or "{" in value or "}" in value
            ):
                raise ValueError("Response header values must be static printable strings (1–256)")
            names.add(lowered)
        return headers

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        if value not in KNOWN_REASONS:
            raise ValueError("Unsupported policy reason")
        return value

    @model_validator(mode="after")
    def validate_name(self):
        if not self.name.strip():
            raise ValueError("Rule name must not be blank")
        return self


class ResponsePolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rules: list[ResponseRule] = Field(default_factory=list, max_length=100)
    notices: dict[str, dict[Locale, Notice]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_rules(self):
        if len({rule.id for rule in self.rules}) != len(self.rules):
            raise ValueError("Duplicate policy rule id")
        for reason, languages in self.notices.items():
            if reason not in KNOWN_REASONS:
                raise ValueError("Unsupported notice reason")
            if "en" not in languages:
                raise ValueError("Each notice reason requires an English fallback")
        for rule in self.rules:
            if rule.active and rule.mode == "notice_200" and rule.reason == "invalid_link":
                raise ValueError("Invalid subscription tokens cannot produce a successful notice")
            if rule.active and rule.mode == "notice_200" and rule.reason not in self.notices:
                raise ValueError(f"Notice template is required for reason: {rule.reason}")
        return self
