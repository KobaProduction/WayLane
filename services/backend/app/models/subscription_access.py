"""Unified operator contract for subscription delivery configuration.

Existing settings, response-policy and device-webhook rows remain the owners
of their own fields. This DTO is a compositional view, not a second store.
"""

from pydantic import BaseModel, ConfigDict, Field

from app.models.settings import Subscription
from app.subscription.response_policy import ResponsePolicy


class DeviceAdmissionSettings(BaseModel):
    model_config = ConfigDict(extra='forbid')
    webhook_enabled: bool = False
    webhook_url: str | None = Field(default=None, max_length=2048)
    device_check_url: str | None = Field(default=None, max_length=2048)


class SubscriptionAccessConfig(BaseModel):
    model_config = ConfigDict(extra='forbid')
    delivery: Subscription
    responses: ResponsePolicy = Field(default_factory=ResponsePolicy)
    devices: DeviceAdmissionSettings = Field(default_factory=DeviceAdmissionSettings)


class SubscriptionAccessSnapshot(BaseModel):
    model_config = ConfigDict(extra='forbid')
    etag: str = Field(min_length=71, max_length=71, pattern=r'^sha256:[0-9a-f]{64}$')
    response_revision: int = Field(ge=0)
    config: SubscriptionAccessConfig
