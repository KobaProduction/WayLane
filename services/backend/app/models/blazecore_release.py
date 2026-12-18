"""Mutable (operator) desired request for the pinned BlazeCore release."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.blazecore_control.domain.official import is_official_namespace
from app.blazecore_control.domain.release import BLAZE_MAX_GENERATION, valid_blaze_image


class OfficialSelectionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(strict=True, pattern=r"^gh:[1-9][0-9]{0,20}$")
    catalog_revision: str = Field(strict=True, pattern=r"^[a-f0-9]{64}$")
    expected_digest: str = Field(strict=True, pattern=r"^sha256:[a-f0-9]{64}$")


class BlazeDesiredInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["deploy", "stop"]
    expected_generation: int = Field(strict=True, ge=0, le=BLAZE_MAX_GENERATION)
    image: str | None = Field(default=None, max_length=128)
    preserve_configuration: bool = Field(default=False, strict=True)
    release: OfficialSelectionInput | None = None

    @model_validator(mode="after")
    def check_action(self):
        if self.action == "stop":
            if self.image is not None or self.release is not None:
                raise ValueError("BlazeCore stop must not include an image or release")
            return self
        if self.release is not None and self.image is not None:
            raise ValueError("Choose either an official catalog release or a legacy immutable image")
        if self.release is None and (not valid_blaze_image(self.image) or is_official_namespace(self.image)):
            raise ValueError("Select the official release in the catalog or enter an approved legacy digest")
        return self
