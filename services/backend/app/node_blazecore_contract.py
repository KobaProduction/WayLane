"""Versioned experimental BlazeCore pilot; never a subscription admission source."""

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

BLAZE_CORE_ID = "blazecore/default"
BLAZE_CAPABILITY = "blazecore.private-socks.v1"
BLAZE_MAX_GENERATION = 2_147_483_647
_IMAGE = re.compile(r"ghcr[.]io/arthurkoba/blazecore@sha256:[0-9a-f]{64}")
BLAZE_ERROR_CODES = frozenset({
    "blazecore_invalid_config", "blazecore_invalid_envelope",
    "blazecore_state_unavailable", "blazecore_stale_generation",
    "blazecore_generation_conflict", "blazecore_interrupted",
    "blazecore_unhealthy", "blazecore_stop_required", "blazecore_apply_failed",
})


def blaze_pilot_config() -> list[dict]:
    return [{
        "name": "waylane-blazecore-pilot",
        "path": "/run/waylane-blazecore/proxy.sock",
        "protocol": {"type": "socks", "udp_enabled": False},
    }]


def valid_blaze_image(image: str | None) -> bool:
    return isinstance(image, str) and _IMAGE.fullmatch(image) is not None


class BlazeDesiredInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["deploy", "stop"]
    expected_generation: int = Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)
    image: str | None = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def check_action(self):
        if self.action == "deploy" and not valid_blaze_image(self.image):
            raise ValueError("BlazeCore deploy requires an immutable official repository digest")
        if self.action == "stop" and self.image is not None:
            raise ValueError("BlazeCore stop must not include an image")
        return self
