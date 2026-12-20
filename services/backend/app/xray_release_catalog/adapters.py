"""Fixed upstream GitHub release inventory and immutable verified public GHCR child."""

import asyncio
import json
import re
from datetime import datetime
from hashlib import sha256

import httpx

from .application import Catalog
from .domain import PACKAGE, PIN, RELEASE_ID, SOURCE, VERSION, Artifact, Entry, Release
from .ports import OfficialSourceUnavailable

_REPO = "https://api.github.com/repos/XTLS/Xray-core"
_REGISTRY = "https://ghcr.io"
_PACKAGE_PATH = "xtls/xray-core"
_INDEX = ("application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json")
_MANIFEST = ("application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json")
_CONFIG = ("application/vnd.oci.image.config.v1+json", "application/vnd.docker.container.image.v1+json")
_MAX_METADATA = 2 * 1024 * 1024


class _InvalidProof(ValueError):
    """An incomplete set of official registry objects cannot be installed."""


async def _body(response: httpx.Response) -> bytes:
    response.raise_for_status()
    parts, total = [], 0
    async for chunk in response.aiter_bytes(chunk_size=65_536):
        total += len(chunk)
        if total > _MAX_METADATA:
            raise _InvalidProof("Upstream metadata exceeded allowed size")
        parts.append(chunk)
    return b"".join(parts)


async def _get(client: httpx.AsyncClient, path: str, **kwargs) -> tuple[bytes, httpx.Headers]:
    async with client.stream("GET", path, **kwargs) as response:
        return await _body(response), response.headers


def _object(raw: bytes) -> dict:
    item = json.loads(raw)
    if not isinstance(item, dict):
        raise _InvalidProof("Expected an object")
    return item


def _release(row: object) -> Release | None:
    if not isinstance(row, dict) or row.get("draft") is not False or type(row.get("prerelease")) is not bool:
        return None
    tag, identifier, published = row.get("tag_name"), row.get("id"), row.get("published_at")
    if type(identifier) is not int or not RELEASE_ID.fullmatch(f"gh:{identifier}"):
        return None
    if not isinstance(tag, str) or not tag.startswith("v") or not VERSION.fullmatch(tag[1:]):
        return None
    if not isinstance(published, str):
        return None
    try:
        when = datetime.fromisoformat(published)
    except ValueError:
        return None
    if when.tzinfo is None:
        return None
    channel = "prerelease" if row["prerelease"] else "stable"
    if channel == "prerelease" and re.search(r"\bnightly\b", str(row.get("name", "")), re.IGNORECASE):
        channel = "nightly"
    return Release(f"gh:{identifier}", tag, tag[1:], channel, when)


async def _listed_releases(client: httpx.AsyncClient) -> tuple[Release, ...]:
    raw, _ = await _get(client, _REPO + "/releases", params={"per_page": 12})
    rows = json.loads(raw)
    if not isinstance(rows, list) or len(rows) > 12:
        raise _InvalidProof("Invalid official release listing")
    releases = tuple(entry for row in rows if (entry := _release(row)) is not None)
    if len({item.id for item in releases}) != len(releases) or len({item.tag for item in releases}) != len(releases):
        raise _InvalidProof("Duplicate official release identity")
    ordered = sorted(releases, key=lambda row: (row.published_at, row.id), reverse=True)
    stable = tuple(item for item in ordered if item.channel == "stable")[:4]
    prereleases = tuple(item for item in ordered if item.channel == "prerelease")[:2]
    nightly = tuple(item for item in ordered if item.channel == "nightly")[:2]
    return (stable or await _latest_stable(client)) + prereleases + nightly


async def _latest_stable(client: httpx.AsyncClient) -> tuple[Release, ...]:
    try:
        raw, _ = await _get(client, _REPO + "/releases/latest")
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 404:
            return ()
        raise
    latest = _release(_object(raw))
    return (latest,) if latest and latest.channel == "stable" else ()


def _tag_object(data: dict) -> tuple[str, str]:
    obj = data.get("object")
    if not isinstance(obj, dict):
        raise _InvalidProof("Missing Git tag object")
    kind, sha = obj.get("type"), obj.get("sha")
    if kind not in {"tag", "commit"} or not isinstance(sha, str) or not SOURCE.fullmatch(sha):
        raise _InvalidProof("Invalid Git tag identity")
    return kind, sha


async def _tag_commit(client: httpx.AsyncClient, tag: str) -> str:
    raw, _ = await _get(client, f"{_REPO}/git/ref/tags/{tag}")
    ref = _object(raw)
    if ref.get("ref") != "refs/tags/" + tag:
        raise _InvalidProof("Unexpected Git reference")
    kind, sha = _tag_object(ref)
    for _ in range(3):
        if kind == "commit":
            return sha
        raw, _ = await _get(client, f"{_REPO}/git/tags/{sha}")
        tag_object = _object(raw)
        if tag_object.get("sha") != sha:
            raise _InvalidProof("Annotated tag identity mismatch")
        kind, sha = _tag_object(tag_object)
    if kind == "commit":
        return sha
    raise _InvalidProof("Git tag nesting exceeded the supported bound")


def _digest(raw: bytes) -> str:
    return "sha256:" + sha256(raw).hexdigest()


def _descriptor(raw: object, formats: tuple[str, ...]) -> tuple[str, int]:
    if not isinstance(raw, dict) or raw.get("mediaType") not in formats:
        raise _InvalidProof("Unrecognized OCI descriptor")
    digest, size = raw.get("digest"), raw.get("size")
    if not isinstance(digest, str) or not PIN.fullmatch(digest) or type(size) is not int or not 1 <= size <= _MAX_METADATA:
        raise _InvalidProof("Invalid OCI descriptor")
    return digest, size


def _matches_platform(row: object) -> bool:
    platform = row.get("platform") if isinstance(row, dict) else None
    return bool(isinstance(platform, dict) and platform.get("os") == "linux"
                and platform.get("architecture") == "amd64")


def _linux_child(index: dict) -> tuple[str, int]:
    manifests = index.get("manifests")
    if not isinstance(manifests, list) or len(manifests) > 64:
        raise _InvalidProof("Invalid OCI index")
    children = [row for row in manifests if _matches_platform(row)]
    if len(children) != 1 or children[0]["platform"].get("variant") not in (None, "", "v1"):
        raise _InvalidProof("Expected one generic Linux amd64 child")
    return _descriptor(children[0], _MANIFEST)


def _cdn_url(location: str | None) -> httpx.URL:
    url = httpx.URL(location or "")
    if (url.scheme != "https" or url.host != "pkg-containers.githubusercontent.com" or
            url.port not in (None, 443) or url.userinfo or url.fragment):
        raise _InvalidProof("Unapproved OCI blob redirect")
    return url


class _Registry:
    def __init__(self, client: httpx.AsyncClient, token: str) -> None:
        self.client = client
        self.auth = {"Authorization": f"Bearer {token}"}

    @classmethod
    async def open(cls, client: httpx.AsyncClient) -> _Registry:
        raw, _ = await _get(client, _REGISTRY + "/token", params={
            "service": "ghcr.io", "scope": f"repository:{_PACKAGE_PATH}:pull",
        })
        token = _object(raw).get("token")
        if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9._~+/-]{1,8192}={0,2}", token):
            raise _InvalidProof("Missing official anonymous registry grant")
        return cls(client, token)

    async def manifest(self, ref: str, media: tuple[str, ...], pin: tuple[str, int] | None = None) -> dict:
        raw, headers = await _get(self.client, f"{_REGISTRY}/v2/{_PACKAGE_PATH}/manifests/{ref}",
                                  headers={**self.auth, "Accept": ", ".join(media)})
        actual = _digest(raw)
        item = _object(raw)
        if headers.get("Docker-Content-Digest") != actual or (pin is not None and (actual, len(raw)) != pin):
            raise _InvalidProof("OCI manifest bytes do not match the stated digest")
        if item.get("schemaVersion") != 2 or item.get("mediaType") not in media:
            raise _InvalidProof("Unrecognized OCI manifest body")
        if headers.get("Content-Type", "").partition(";")[0] not in media:
            raise _InvalidProof("Unrecognized OCI manifest response format")
        return item

    async def config(self, descriptor: object) -> dict:
        digest, size = _descriptor(descriptor, _CONFIG)
        path = f"{_REGISTRY}/v2/{_PACKAGE_PATH}/blobs/{digest}"
        async with self.client.stream("GET", path, headers=self.auth) as response:
            if response.status_code in {302, 307}:
                custom = _cdn_url(response.headers.get("location"))
                raw, _ = await _get(self.client, str(custom))
            else:
                raw = await _body(response)
        if (_digest(raw), len(raw)) != (digest, size):
            raise _InvalidProof("OCI config bytes do not match the descriptor")
        return _object(raw)

    async def platform_pin(self, version: str) -> str:
        index = await self.manifest(version, _INDEX)
        child = _linux_child(index)
        item = await self.manifest(child[0], _MANIFEST, pin=child)
        config = await self.config(item.get("config"))
        if (config.get("os"), config.get("architecture")) != ("linux", "amd64"):
            raise _InvalidProof("OCI config platform did not match the official child")
        return child[0]


async def _official_entry(client: httpx.AsyncClient, registry: _Registry | None, row: Release) -> Entry:
    try:
        sha = await _tag_commit(client, row.tag)
    except (httpx.HTTPError, ValueError):
        return Entry(row, "unverified", reason="source_unverified")
    if registry is None:
        return Entry(row, "unavailable", reason="registry_unavailable", source_sha=sha)
    try:
        digest = await registry.platform_pin(row.version)
    except httpx.HTTPError:
        return Entry(row, "unavailable", reason="registry_unavailable", source_sha=sha)
    except (ValueError, httpx.InvalidURL):
        return Entry(row, "unverified", reason="image_metadata_unverified", source_sha=sha)
    artifact = Artifact(f"{PACKAGE}@{digest}", row.version, sha)
    return Entry(row, "preparable", source_sha=sha, artifact=artifact)


async def _anonymous_registry(client: httpx.AsyncClient) -> _Registry | None:
    try:
        return await _Registry.open(client)
    except (httpx.HTTPError, ValueError):
        return None


class GitHubXrayReleaseSource:
    def __init__(self, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.transport = transport

    async def entries(self) -> tuple[Entry, ...]:
        try:
            async with asyncio.timeout(16), httpx.AsyncClient(
                follow_redirects=False, trust_env=False, timeout=httpx.Timeout(5),
                transport=self.transport, limits=httpx.Limits(max_connections=8),
                headers={"User-Agent": "WayLane-Xray-release-catalog", "Accept": "application/vnd.github+json"},
            ) as client:
                rows = await _listed_releases(client)
                if not rows:
                    return ()
                registry = await _anonymous_registry(client)
                return tuple(await asyncio.gather(*(_official_entry(client, registry, release) for release in rows)))
        except (httpx.HTTPError, TimeoutError, ValueError) as exc:
            raise OfficialSourceUnavailable("Official Xray releases are unavailable") from exc


catalog = Catalog(GitHubXrayReleaseSource())
