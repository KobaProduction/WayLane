"""Single subscription configuration document, protected against stale edits."""

from pydantic import BaseModel, ConfigDict, Field

from app.models.settings import HWIDSettings, Subscription


class SubscriptionAccessSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")
    etag: str = Field(min_length=71, max_length=71, pattern=r"^sha256:[0-9a-f]{64}$")
    config: Subscription
    hwid: HWIDSettings | None = None
