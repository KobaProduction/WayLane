"""Negotiated private BlazeCore pilot release and immutable image contract."""

import re

from .archive import decode_archive_config
from .official import OFFICIAL_IMAGE_PREFIX, decode_official_config, is_official_namespace

BLAZE_CORE_ID = "blazecore/default"
BLAZE_CAPABILITY = "blazecore.private-socks.v1"
BLAZE_MANAGEMENT_CAPABILITY = "blazecore.management.v1"
BLAZE_RELEASE_SELECTION_CAPABILITY = "blazecore.release-selection.v1"
BLAZE_LEGACY_IMAGE_PREFIX = "ghcr.io/arthurkoba/blazecore@sha256:"
BLAZE_RELEASE_PREFIXES = (BLAZE_LEGACY_IMAGE_PREFIX, OFFICIAL_IMAGE_PREFIX)
# Historical 0.1.3 compatibility target, not the current release channel.
BLAZE_STABLE_IMAGE = (
    "ghcr.io/arthurkoba/blazecore@sha256:"
    "dd39f14b937ac842ee9dc280b0d3acd541338b75897a5b50fea21eedde3b14c3"
)
BLAZE_MAX_GENERATION = 2_147_483_647
_IMAGE = re.compile(r"(?:" + "|".join(re.escape(prefix) for prefix in BLAZE_RELEASE_PREFIXES) + r")[0-9a-f]{64}")
BLAZE_ERROR_CODES = frozenset({
    "blazecore_invalid_config", "blazecore_invalid_envelope",
    "blazecore_state_unavailable", "blazecore_stale_generation",
    "blazecore_generation_conflict", "blazecore_interrupted",
    "blazecore_unhealthy", "blazecore_stop_required", "blazecore_apply_failed",
})


def blaze_pilot_config(image: str | None = None) -> list[dict]:
    config = [{
        "name": "waylane-blazecore-pilot",
        "path": "/run/waylane-blazecore/proxy.sock",
        "protocol": {"type": "socks", "udp_enabled": False},
    }]
    if valid_blaze_image(image):
        config.append({
            "name": "waylane-blazecore-managed",
            "path": "/run/waylane-blazecore/vless.sock",
            "protocol": {"type": "vless", "managed_users": True, "udp_enabled": False},
        })
    return config


def valid_managed_config(image: str | None, config: object) -> bool:
    if image is None:
        return decode_archive_config(config) is not None
    if not valid_blaze_image(image):
        return False
    if is_official_namespace(image):
        return decode_official_config(config) is not None
    return config == blaze_pilot_config(image)


def valid_blaze_image(image: str | None) -> bool:
    return isinstance(image, str) and _IMAGE.fullmatch(image) is not None
