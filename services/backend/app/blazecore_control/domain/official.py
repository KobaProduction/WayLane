"""Canonical release metadata persisted with an exact secret-free native seed."""

import re
from dataclasses import asdict, dataclass

OFFICIAL_IMAGE_PREFIX = "ghcr.io/kobaproduction/blazecore@sha256:"
OFFICIAL_IMAGE_CAPABILITY = "blazecore.official-image.v1"
_RELEASE_ID = re.compile(r"gh:[1-9][0-9]{0,20}")
_TAG = re.compile(r"v[0-9]+\.[0-9]+(?:\.[0-9]+)?")
_SOURCE = re.compile(r"[0-9a-f]{40}")


@dataclass(frozen=True, slots=True)
class OfficialRelease:
    id: str
    tag: str
    source_sha: str

    @property
    def version(self) -> str:
        return self.tag.removeprefix("v")

    def valid(self) -> bool:
        fields = (_RELEASE_ID, self.id), (_TAG, self.tag), (_SOURCE, self.source_sha)
        return all(isinstance(value, str) and pattern.fullmatch(value) for pattern, value in fields)


def is_official_namespace(image: str | None) -> bool:
    return isinstance(image, str) and image.startswith(OFFICIAL_IMAGE_PREFIX)


def _listener(kind: str, socket: str, *, managed: bool = False) -> dict:
    protocol = {"type": kind, "udp_enabled": False}
    if managed:
        protocol["managed_users"] = True
    return {"path": f"/run/waylane-blazecore/{socket}.sock", "protocol": protocol, "routing": "waylane-direct"}


def official_seed() -> dict:
    return {
        "version": 1,
        "inbounds": {
            "waylane-blazecore-pilot": _listener("socks", "proxy"),
            "waylane-blazecore-managed": _listener("vless", "vless", managed=True),
        },
        "outbounds": {"direct": {"protocol": {"type": "direct"}}},
        "routing": {"waylane-direct": {"rules": [], "default": {"type": "route", "target": "direct"}}},
    }


def encode_official_config(release: OfficialRelease) -> dict:
    if not release.valid():
        raise ValueError("Invalid official BlazeCore release identity")
    return {"record_version": 1, "release": asdict(release), "seed": official_seed()}


def decode_official_config(config: object) -> OfficialRelease | None:
    if not isinstance(config, dict) or set(config) != {"record_version", "release", "seed"}:
        return None
    if type(config["record_version"]) is not int or config["record_version"] != 1 or config["seed"] != official_seed():
        return None
    release = config["release"]
    if not isinstance(release, dict) or set(release) != {"id", "tag", "source_sha"}:
        return None
    receipt = OfficialRelease(**release)
    return receipt if receipt.valid() else None
