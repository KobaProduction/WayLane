"""Fixed-origin GitHub releases, authenticated or public immutable OCI resolution, and standard provenance verification."""

import asyncio
import json
import logging
import os
import re
import shutil
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from datetime import datetime
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx

from app.node_oci_settings.adapters.ghcr import SharedKey, exchange

from .application import ArchiveCatalog
from .domain import (
    ARCHIVE_ASSET_ID_MAX,
    ARCHIVE_DIGEST,
    ARCHIVE_MAX_SIZE,
    ARCHIVE_NAME,
    ARCHIVE_TAG,
    OCI_DIGEST,
    OFFICIAL_IMAGE,
    OFFICIAL_REPOSITORY,
    RELEASE_TAG,
    SOURCE_SHA,
    ArchiveArtifact,
    ArchiveCandidate,
    ArchiveSelectionConflict,
    ArchiveSnapshot,
    Entry,
    Release,
    Selection,
)
from .ports import ReleaseSourceUnavailable

logger = logging.getLogger(__name__)

_GITHUB = "https://api.github.com/repos/" + OFFICIAL_REPOSITORY
_REGISTRY = "https://ghcr.io"
_PACKAGE = OFFICIAL_IMAGE.removeprefix("ghcr.io/")
_MAX_RESPONSE = 1_048_576
_INDEX_TYPES = (
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
)
_MANIFEST_TYPES = (
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
)
_SIGNER_WORKFLOW = OFFICIAL_REPOSITORY + "/.github/workflows/docker-publish.yml"
_SOURCE_REPOSITORY_ID = "1454288900"
_PROVENANCE_PREDICATE = "https://slsa.dev/provenance/v1"


@dataclass(frozen=True, slots=True)
class _Manifest:
    document: dict
    digest: str
    raw: bytes


class _InvalidProof(ValueError):
    """Unexpected network metadata is never considered a release receipt."""


def _object(raw: bytes) -> dict:
    item = json.loads(raw)
    if not isinstance(item, dict):
        raise _InvalidProof("Expected a JSON object")
    return item


async def _body(response: httpx.Response) -> bytes:
    response.raise_for_status()
    parts, total = [], 0
    async for payload in response.aiter_bytes(chunk_size=65_536):
        total += len(payload)
        if total > _MAX_RESPONSE:
            raise _InvalidProof("Official metadata exceeded the allowed size")
        parts.append(payload)
    return b"".join(parts)


async def _request(client: httpx.AsyncClient, url: str, **kwargs) -> tuple[bytes, httpx.Headers]:
    async with client.stream("GET", url, **kwargs) as result:
        return await _body(result), result.headers


def _release(row: dict) -> Release | None:
    if not isinstance(row, dict) or row.get("draft") is not False:
        return None
    tag, identifier, prerelease = row.get("tag_name"), row.get("id"), row.get("prerelease")
    if type(identifier) is not int or identifier <= 0 or type(prerelease) is not bool:
        return None
    if not isinstance(tag, str) or len(tag) > 24 or not RELEASE_TAG.fullmatch(tag):
        return None
    value = row.get("published_at")
    if not isinstance(value, str):
        return None
    try:
        published_at = datetime.fromisoformat(value)
    except ValueError:
        return None
    if published_at.tzinfo is None:
        return None
    channel = "prerelease" if prerelease else "stable"
    if prerelease and row.get("name") == f"BlazeCore Nightly {tag[1:]}":
        channel = "nightly"
    return Release(f"gh:{identifier}", tag, channel, published_at)


async def _releases(client: httpx.AsyncClient) -> tuple[Release, ...]:
    raw, _ = await _request(client, _GITHUB + "/releases", params={"per_page": 6})
    rows = json.loads(raw)
    if not isinstance(rows, list) or len(rows) > 6:
        raise _InvalidProof("Unexpected official release inventory")
    items = tuple(item for row in rows if (item := _release(row)) is not None)
    if len({item.id for item in items}) != len(items) or len({item.tag for item in items}) != len(items):
        raise _InvalidProof("Ambiguous official release inventory")
    return items


async def _source(client: httpx.AsyncClient, release: Release) -> Release:
    # GitHub's commits endpoint resolves the tag (including annotated tags) to its commit.
    raw, _ = await _request(client, f"{_GITHUB}/commits/{release.tag}")
    value = _object(raw).get("sha")
    if not isinstance(value, str) or not SOURCE_SHA.fullmatch(value):
        raise _InvalidProof("Release tag lacks an exact commit")
    return replace(release, source_sha=value)


def _digest(raw: bytes) -> str:
    return "sha256:" + sha256(raw).hexdigest()


def _descriptor(value: object) -> str:
    digest = value.get("digest") if isinstance(value, dict) else None
    if not isinstance(digest, str) or not OCI_DIGEST.fullmatch(digest):
        raise _InvalidProof("Invalid OCI descriptor")
    return digest


def _amd64(index: dict) -> str:
    descriptors = index.get("manifests")
    if index.get("mediaType") not in _INDEX_TYPES or not isinstance(descriptors, list):
        raise _InvalidProof("Official image must be an OCI index")
    platforms = [item for item in descriptors if isinstance(item, dict) and isinstance(item.get("platform"), dict)]
    supported = [item for item in platforms if (item["platform"].get("os"), item["platform"].get("architecture"))
                 == ("linux", "amd64")]
    if len(supported) != 1:
        raise _InvalidProof("Expected exactly one Linux amd64 image")
    return _descriptor(supported[0])


def _blob_location(raw: str | None) -> httpx.URL:
    try:
        url = httpx.URL(raw or "")
    except httpx.InvalidURL as exc:
        raise _InvalidProof("Invalid OCI blob redirect") from exc
    if (url.scheme != "https" or url.host != "pkg-containers.githubusercontent.com" or
            url.port not in (None, 443) or url.username or url.password or url.fragment):
        raise _InvalidProof("Unapproved OCI blob redirect")
    return url


class ReleaseRegistry:
    """Never use WayLane Node credentials or import the controller's Docker auth."""

    def __init__(self, client: httpx.AsyncClient, token: str) -> None:
        self.client = client
        self.header = {"Authorization": f"Bearer {token}"}

    @classmethod
    async def open(cls, client: httpx.AsyncClient) -> ReleaseRegistry:
        raw, _ = await _request(client, _REGISTRY + "/token", params={
            "service": "ghcr.io", "scope": f"repository:{_PACKAGE}:pull",
        })
        token = _object(raw).get("token")
        if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9._~+/-]{1,8192}={0,2}", token):
            raise _InvalidProof("Official registry did not provide anonymous access")
        return cls(client, token)

    async def manifest(self, reference: str, media_types: tuple[str, ...]) -> _Manifest:
        raw, headers = await _request(
            self.client, f"{_REGISTRY}/v2/{_PACKAGE}/manifests/{reference}",
            headers={**self.header, "Accept": ", ".join(media_types)},
        )
        digest = _digest(raw)
        if headers.get("Docker-Content-Digest", digest) != digest:
            raise _InvalidProof("Registry digest disagrees with the manifest bytes")
        return _Manifest(_object(raw), digest, raw)

    async def check_config(self, image: dict, source_sha: str | None) -> None:
        if image.get("mediaType") not in _MANIFEST_TYPES:
            raise _InvalidProof("Unrecognized Linux image manifest")
        digest = _descriptor(image.get("config"))
        raw = await self._blob(digest)
        config = _object(raw)
        settings = config.get("config")
        labels = settings.get("Labels") if isinstance(settings, dict) else None
        if _digest(raw) != digest or (config.get("os"), config.get("architecture")) != ("linux", "amd64"):
            raise _InvalidProof("The Linux image configuration digest or platform did not match")
        if not isinstance(labels, dict) or labels.get("org.opencontainers.image.revision") != source_sha:
            raise _InvalidProof("The image revision did not match the official Git tag")

    async def _blob(self, digest: str) -> bytes:
        url = f"{_REGISTRY}/v2/{_PACKAGE}/blobs/{digest}"
        async with self.client.stream("GET", url, headers=self.header) as response:
            if response.status_code not in {302, 307}:
                return await _body(response)
            location = _blob_location(response.headers.get("location"))
        raw, _ = await _request(self.client, str(location))
        return raw

    async def release_index(self, release: Release) -> _Manifest:
        # docker-publish.yml promotes only stable builds to a version-only tag.
        # Resolve the original build tag for previews, never the moving master alias.
        reference = release.tag
        if release.channel in {"prerelease", "nightly"}:
            reference = f"sha-{release.source_sha}-{release.tag}"
        index = await self.manifest(reference, _INDEX_TYPES)
        child = _amd64(index.document)
        image = await self.manifest(child, _MANIFEST_TYPES)
        if image.digest != child:
            raise _InvalidProof("The Linux image digest did not match the index")
        await self.check_config(image.document, release.source_sha)
        return index


async def _public_bundles(client: httpx.AsyncClient, digest: str) -> bytes:
    raw, _ = await _request(client, f"{_GITHUB}/attestations/{digest}", params={"per_page": 8})
    records = _object(raw).get("attestations")
    if not isinstance(records, list) or not 1 <= len(records) <= 8:
        raise _InvalidProof("No bounded official provenance bundle")
    bundles = [record["bundle"] for record in records if isinstance(record, dict) and isinstance(record.get("bundle"), dict)]
    if not bundles or len(bundles) != len(records):
        raise _InvalidProof("Invalid official provenance envelope")
    return "\n".join(json.dumps(bundle, separators=(",", ":")) for bundle in bundles).encode()


def _verifier_environment(workspace: Path) -> dict[str, str]:
    return {
        **({"SystemRoot": os.environ.get("SystemRoot", ""), "USERPROFILE": str(workspace)} if os.name == "nt" else {}),
        "PATH": "/usr/local/bin:/usr/bin", "HOME": str(workspace),
        "GH_CONFIG_DIR": str(workspace / "github"), "XDG_CACHE_HOME": str(workspace / "cache"),
        "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1",
    }


def _verified_subjects(record: object) -> tuple[dict, ...]:
    if not isinstance(record, dict):
        return ()
    result = record.get("verificationResult")
    if not isinstance(result, dict) or not _matches_source_repository(result.get("signature")):
        return ()
    statement = result.get("statement")
    if not isinstance(statement, dict) or statement.get("predicateType") != _PROVENANCE_PREDICATE:
        return ()
    subjects = statement.get("subject")
    if not isinstance(subjects, list):
        return ()
    return tuple(subject for subject in subjects if isinstance(subject, dict))


def _matches_source_repository(signature: object) -> bool:
    certificate = signature.get("certificate") if isinstance(signature, dict) else None
    return (isinstance(certificate, dict) and
            certificate.get("sourceRepositoryIdentifier") in (_SOURCE_REPOSITORY_ID, int(_SOURCE_REPOSITORY_ID)))


def _verified_subject(raw: bytes, digest: str, *, name: str = OFFICIAL_IMAGE) -> bool:
    results = json.loads(raw)
    if not isinstance(results, list):
        return False
    expected = {"sha256": digest.removeprefix("sha256:")}
    return any(subject.get("name") == name and subject.get("digest") == expected
               for record in results for subject in _verified_subjects(record))


class _AttestationUnavailable(Exception):
    """The verifier could not complete its check due to a temporary failure."""


def _proof_failure(release: Release, reason: str, *, temporary: bool = False) -> bool:
    logger.warning("BlazeCore %s attestation failed: %s", release.tag, reason)
    if temporary:
        raise _AttestationUnavailable(reason)
    return False


@asynccontextmanager
async def _proof_workspace(prefix: str):
    directory = TemporaryDirectory(prefix=prefix)
    try:
        yield Path(directory.name)
    finally:
        # Windows can briefly retain a handle on gh's state after the CLI
        # exits. Retry only cleanup, never the download or verification.
        for delay in (0.05, 0.15, 0.5):
            try:
                directory.cleanup()
                break
            except PermissionError:
                await asyncio.sleep(delay)
        else:
            directory.cleanup()


async def _measure_image(binary: str, source: str, manifest: _Manifest, bundles: bytes) -> bytes | None:
    async with _proof_workspace("waylane-blaze-proof-") as directory:
        payload = directory / "index.json"
        proof = directory / "provenance.jsonl"
        payload.write_bytes(manifest.raw)
        proof.write_bytes(bundles)
        return await _verify_process(binary, source, payload, proof)


class GitHubAttestation:
    """Verify public signed bundles locally with a fenced GitHub CLI invocation."""

    def __init__(self, binary: str | None = None) -> None:
        self.binary = binary

    async def verify(self, client: httpx.AsyncClient, release: Release, manifest: _Manifest) -> bool:
        path = os.environ.get("PATH") if os.name == "nt" else "/usr/local/bin:/usr/bin"
        binary = self.binary or shutil.which("gh.exe" if os.name == "nt" else "gh", path=path)
        if not binary or not Path(binary).is_absolute():
            return _proof_failure(release, "GitHub CLI unavailable")
        if not SOURCE_SHA.fullmatch(release.source_sha or "") or not OCI_DIGEST.fullmatch(manifest.digest):
            return _proof_failure(release, "invalid source or manifest digest")
        try:
            bundles = await _public_bundles(client, manifest.digest)
            measured = await _measure_image(binary, release.source_sha, manifest, bundles)
            if measured is None:
                return _proof_failure(release, "GitHub CLI rejected proof")
            return _verified_subject(measured, manifest.digest) or _proof_failure(release, "subject or source mismatch")
        except httpx.HTTPStatusError as exc:
            code = exc.response.status_code
            return _proof_failure(release, f"GitHub HTTP {code}", temporary=code in {408, 429} or code >= 500)
        except (httpx.TransportError, TimeoutError, PermissionError) as exc:
            return _proof_failure(release, type(exc).__name__, temporary=True)
        except (httpx.HTTPError, OSError, ValueError) as exc:
            return _proof_failure(release, type(exc).__name__)


async def _verify_process(
    binary: str, source: str, payload: Path, proof: Path, *,
    source_ref: str = "refs/heads/stable", workflow: str = _SIGNER_WORKFLOW,
) -> bytes | None:
    process = await asyncio.create_subprocess_exec(
        binary, "attestation", "verify", str(payload), "--bundle", str(proof),
        "--repo", OFFICIAL_REPOSITORY, "--source-digest", source, "--source-ref", source_ref,
        "--signer-workflow", workflow, "--format", "json",
        cwd=str(payload.parent), env=_verifier_environment(payload.parent),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    return await _wait_verifier(process, timeout=30 if workflow == _SIGNER_WORKFLOW else 8)


async def _read_proof_output(stream: asyncio.StreamReader) -> bytes:
    parts, total = [], 0
    while part := await stream.read(65_536):
        total += len(part)
        if total > _MAX_RESPONSE:
            raise _InvalidProof("Attestation verification output exceeded the limit")
        parts.append(part)
    return b"".join(parts)


async def _wait_verifier(process: asyncio.subprocess.Process, *, timeout: int) -> bytes | None:
    try:
        async with asyncio.timeout(timeout):
            assert process.stdout is not None
            output = await _read_proof_output(process.stdout)
            code = await process.wait()
            if code:
                logger.warning("GitHub attestation verifier exited with code %d", code)
                return None
            return output
    finally:
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
            await process.wait()


def _registry_reason(error: Exception) -> str:
    if isinstance(error, httpx.HTTPStatusError):
        if error.response.status_code in {401, 403}:
            return "registry_auth_required"
        if error.response.status_code == 404:
            return "registry_image_unavailable"
    return "registry_pull_unavailable"


async def _registry(client: httpx.AsyncClient, key: SharedKey | None) -> ReleaseRegistry | str:
    try:
        if key is not None:
            return ReleaseRegistry(client, await exchange(client, key, OFFICIAL_IMAGE))
        return await ReleaseRegistry.open(client)
    except (httpx.HTTPError, ValueError) as error:
        return _registry_reason(error)


def _nightly_run(run: dict, tags: set[str]) -> Release | None:
    if (run.get("event"), run.get("head_branch"), run.get("conclusion")) != ("push", "master", "success"):
        return None
    source, number = run.get("head_sha"), run.get("run_number")
    if type(number) is not int or not isinstance(source, str) or not SOURCE_SHA.fullmatch(source):
        return None
    prefix = f"sha-{source}-"
    matches = [item[len(prefix):] for item in tags if item.startswith(prefix) and RELEASE_TAG.fullmatch(item[len(prefix):])]
    if len(matches) != 1 or matches[0].split(".")[-1] != str(number):
        return None
    tag = matches[0]
    release = _release({"id": run.get("id"), "draft": False, "tag_name": tag,
                        "published_at": run.get("created_at"), "prerelease": True})
    return replace(release, channel="nightly", source_sha=source) if release else None


async def _nightly_images(registry: ReleaseRegistry) -> tuple[Release, ...]:
    raw, _ = await _request(registry.client, f"{_REGISTRY}/v2/{_PACKAGE}/tags/list",
                            params={"n": 1000}, headers=registry.header)
    listed = _object(raw).get("tags")
    if not isinstance(listed, list) or not all(isinstance(item, str) for item in listed):
        return ()
    tags = set(listed)
    raw, _ = await _request(registry.client, _GITHUB + "/actions/workflows/build.yml/runs",
                            params={"branch": "master", "event": "push", "status": "success", "per_page": 12})
    runs = _object(raw).get("workflow_runs")
    if not isinstance(runs, list) or len(runs) > 12:
        return ()
    return tuple(release for run in runs if isinstance(run, dict) and (release := _nightly_run(run, tags)))


async def _with_nightlies(registry: ReleaseRegistry | str, releases: tuple[Release, ...]) -> tuple[Release, ...]:
    if isinstance(registry, str):
        return releases
    try:
        extra = await _nightly_images(registry)
    except (httpx.HTTPError, ValueError):
        return releases
    ids, tags = {item.id for item in releases}, {item.tag for item in releases}
    result = list(releases)
    for row in extra:
        if row.id not in ids and row.tag not in tags:
            result.append(row)
            tags.add(row.tag)
            ids.add(row.id)
    return tuple(result[:len(releases) + 4])


class GitHubReleaseSource:
    def __init__(self, attestation: GitHubAttestation, *, transport: httpx.AsyncBaseTransport | None = None,
                 key: SharedKey | None = None) -> None:
        self.key = key
        self.attestation = attestation
        self.transport = transport

    async def entries(self, releases: tuple[Release, ...] | None = None) -> tuple[Entry, ...]:
        try:
            async with httpx.AsyncClient(
                follow_redirects=False, trust_env=False, timeout=httpx.Timeout(4),
                limits=httpx.Limits(max_connections=8), transport=self.transport,
                headers={"User-Agent": "WayLane-BlazeCore-release-catalog", "Accept": "application/vnd.github+json"},
            ) as client:
                registry = await _registry(client, self.key)
                if releases is None:
                    releases = await _with_nightlies(registry, await _releases(client))
                entries = await asyncio.gather(*(self._entry(client, registry, release) for release in releases))
        except (httpx.HTTPError, ValueError) as exc:
            raise ReleaseSourceUnavailable("Official release metadata is unavailable") from exc
        return tuple(entries)

    async def _entry(self, client: httpx.AsyncClient, registry: ReleaseRegistry | str, release: Release) -> Entry:
        if isinstance(registry, str):
            return Entry(release, "registry_unavailable", reason=registry)
        try:
            if release.source_sha is None:
                release = await _source(client, release)
        except (httpx.HTTPError, ValueError):
            return Entry(release, "unverified", reason="source_unverified")
        return await self._verified_release(client, registry, release)

    async def _verified_release(self, client: httpx.AsyncClient, registry: ReleaseRegistry, release: Release) -> Entry:
        try:
            manifest = await registry.release_index(release)
        except httpx.HTTPError as error:
            return Entry(release, "registry_unavailable", reason=_registry_reason(error))
        except ValueError:
            return Entry(release, "unverified", reason="image_metadata_unverified")
        try:
            if release.channel == "stable" and not await self.attestation.verify(client, release, manifest):
                return Entry(release, "unverified", reason="official_attestation_unverified")
        except _AttestationUnavailable:
            return Entry(release, "unverified", reason="official_attestation_unverified", pending_digest=manifest.digest)
        return Entry(release, "selectable", digest=manifest.digest)


_ARCHIVE_WORKFLOW = OFFICIAL_REPOSITORY + "/.github/workflows/build.yml"
_ARCHIVE_DOWNLOAD = "https://github.com/" + OFFICIAL_REPOSITORY + "/releases/download"
_ARCHIVE_REDIRECT_PATH = f"/github-production-release-asset/{_SOURCE_REPOSITORY_ID}/"
_ARCHIVE_MISMATCH = "archive_digest_mismatch"


def _asset_metadata(row: dict, release: Release) -> ArchiveCandidate | None:
    assets = row.get("assets")
    if not isinstance(assets, list):
        return None
    matching = [asset for asset in assets if isinstance(asset, dict) and asset.get("name") == ARCHIVE_NAME]
    if len(matching) != 1:
        return None
    asset = matching[0]
    identifier, size, digest = asset.get("id"), asset.get("size"), asset.get("digest")
    if asset.get("state") != "uploaded" or type(identifier) is not int or not 1 <= identifier <= ARCHIVE_ASSET_ID_MAX:
        return None
    if type(size) is not int or not 1 <= size <= ARCHIVE_MAX_SIZE:
        return None
    if not isinstance(digest, str) or not ARCHIVE_DIGEST.fullmatch(digest):
        return None
    return ArchiveCandidate(release, identifier, ARCHIVE_NAME, size, digest)


def _potential_archive(row: dict) -> ArchiveCandidate | None:
    release = _release(row)
    if release is None or not ARCHIVE_TAG.fullmatch(release.tag):
        return None
    if release.channel == "prerelease":
        return None
    return _asset_metadata(row, release)


async def _latest_archive(client: httpx.AsyncClient) -> tuple[ArchiveCandidate, ...]:
    try:
        raw, _ = await _request(client, _GITHUB + "/releases/latest")
    except httpx.HTTPStatusError as error:
        if error.response.status_code == 404:
            return ()
        raise
    latest = _potential_archive(_object(raw))
    return (latest,) if latest and latest.release.channel == "stable" else ()


async def _potential_archives(client: httpx.AsyncClient) -> tuple[ArchiveCandidate, ...]:
    raw, _ = await _request(client, _GITHUB + "/releases", params={"per_page": 6})
    rows = json.loads(raw)
    if not isinstance(rows, list) or len(rows) > 6:
        raise _InvalidProof("Unexpected archive release inventory")
    candidates = tuple(candidate for row in rows if (candidate := _potential_archive(row)) is not None)
    if len({item.release.id for item in candidates}) != len(candidates):
        raise _InvalidProof("Ambiguous archive release IDs")
    if len({item.release.tag for item in candidates}) != len(candidates):
        raise _InvalidProof("Ambiguous archive release tags")
    stable = () if any(item.release.channel == "stable" for item in candidates) else await _latest_archive(client)
    if stable and any(stable[0].release.id == item.release.id or stable[0].release.tag == item.release.tag
                      for item in candidates):
        raise _InvalidProof("Archive channel changed during discovery")
    return _canonical_archive_order(stable + candidates)


def _canonical_archive_order(candidates: tuple[ArchiveCandidate, ...]) -> tuple[ArchiveCandidate, ...]:
    stable_digests = {item.archive_digest for item in candidates if item.release.channel == "stable"}
    unique = tuple(item for item in candidates if item.release.channel != "nightly"
                   or item.archive_digest not in stable_digests)
    return tuple(sorted(unique, key=lambda item: (item.release.published_at, item.release.id), reverse=True))


def _tag_object(document: dict) -> tuple[str, str]:
    item = document.get("object")
    if not isinstance(item, dict):
        raise _InvalidProof("The release lacks an exact Git tag object")
    kind, sha = item.get("type"), item.get("sha")
    if kind not in ("tag", "commit") or not isinstance(sha, str) or not SOURCE_SHA.fullmatch(sha):
        raise _InvalidProof("The release Git tag does not identify a commit")
    return kind, sha


async def _exact_tag_commit(client: httpx.AsyncClient, tag: str) -> str:
    raw, _ = await _request(client, f"{_GITHUB}/git/ref/tags/{tag}")
    ref = _object(raw)
    if ref.get("ref") != f"refs/tags/{tag}":
        raise _InvalidProof("Official Git ref did not match the release tag")
    kind, sha = _tag_object(ref)
    for _ in range(3):
        if kind == "commit":
            return sha
        raw, _ = await _request(client, f"{_GITHUB}/git/tags/{sha}")
        annotation = _object(raw)
        if annotation.get("sha") != sha:
            raise _InvalidProof("Unexpected annotated tag identity")
        kind, sha = _tag_object(annotation)
    if kind == "commit":
        return sha
    raise _InvalidProof("Official Git tag nesting exceeded the supported bound")


async def _candidate_source(client: httpx.AsyncClient, candidate: ArchiveCandidate) -> ArchiveCandidate | None:
    try:
        source = await _exact_tag_commit(client, candidate.release.tag)
    except httpx.HTTPStatusError as error:
        if error.response.status_code != 404:
            raise
        return None
    return replace(candidate, release=replace(candidate.release, source_sha=source))


def _asset_redirect(raw: str | None) -> httpx.URL:
    try:
        url = httpx.URL(raw or "")
    except httpx.InvalidURL as error:
        raise ArchiveSelectionConflict("archive_unavailable") from error
    if (url.scheme != "https" or url.host != "release-assets.githubusercontent.com"
            or url.port not in (None, 443) or url.userinfo or url.fragment
            or not url.path.startswith(_ARCHIVE_REDIRECT_PATH)):
        raise ArchiveSelectionConflict("archive_unavailable")
    return url


def _check_download_headers(response: httpx.Response, expected_size: int) -> None:
    response.raise_for_status()
    if response.status_code != 200 or response.headers.get("content-encoding", "identity") != "identity":
        raise ArchiveSelectionConflict("archive_unavailable")
    size = response.headers.get("content-length")
    if size is not None and size != str(expected_size):
        raise ArchiveSelectionConflict(_ARCHIVE_MISMATCH)


async def _write_archive(response: httpx.Response, file: Path, candidate: ArchiveCandidate) -> None:
    _check_download_headers(response, candidate.asset_size)
    digest, total = sha256(), 0
    with file.open("xb") as target:
        async for part in response.aiter_bytes(chunk_size=65_536):
            total += len(part)
            if total > candidate.asset_size:
                raise ArchiveSelectionConflict(_ARCHIVE_MISMATCH)
            target.write(part)
            digest.update(part)
    if total != candidate.asset_size or "sha256:" + digest.hexdigest() != candidate.archive_digest:
        raise ArchiveSelectionConflict(_ARCHIVE_MISMATCH)


async def _download_archive(client: httpx.AsyncClient, file: Path, candidate: ArchiveCandidate) -> None:
    url = f"{_ARCHIVE_DOWNLOAD}/{candidate.release.tag}/{ARCHIVE_NAME}"
    headers = {"Accept": "application/octet-stream", "Accept-Encoding": "identity"}
    async with client.stream("GET", url, headers=headers) as response:
        if response.status_code not in {301, 302, 307, 308}:
            await _write_archive(response, file, candidate)
            return
        redirected = _asset_redirect(response.headers.get("location"))
    async with client.stream("GET", redirected, headers=headers) as response:
        await _write_archive(response, file, candidate)


async def _verify_archive_bundle(
    client: httpx.AsyncClient, binary: str, candidate: ArchiveCandidate, file: Path, source: str,
) -> None:
    try:
        bundles = await _public_bundles(client, candidate.archive_digest)
        proof = file.parent / "provenance.jsonl"
        proof.write_bytes(bundles)
        measured = await _verify_process(
            binary, source, file, proof, source_ref="refs/heads/master", workflow=_ARCHIVE_WORKFLOW,
        )
        verified = measured is not None and _verified_subject(measured, candidate.archive_digest, name=ARCHIVE_NAME)
    except (httpx.HTTPError, OSError, ValueError):
        verified = False
    if not verified:
        raise ArchiveSelectionConflict("archive_attestation_unverified")


def _archive_artifact(candidate: ArchiveCandidate, source: str) -> ArchiveArtifact:
    release = candidate.release
    return ArchiveArtifact(
        release.id, release.tag, release.version, source, candidate.asset_id,
        candidate.asset_name, candidate.asset_size, candidate.archive_digest,
    )


def _expected_archive_source(candidate: ArchiveCandidate) -> str:
    release = candidate.release
    source = release.source_sha
    if (release.channel not in {"stable", "nightly"} or not ARCHIVE_TAG.fullmatch(release.tag)
            or not source or not SOURCE_SHA.fullmatch(source)
            or not re.fullmatch(r"gh:[1-9][0-9]*", release.id)
            or candidate.asset_name != ARCHIVE_NAME or not 1 <= candidate.asset_id <= ARCHIVE_ASSET_ID_MAX
            or not 1 <= candidate.asset_size <= ARCHIVE_MAX_SIZE
            or not ARCHIVE_DIGEST.fullmatch(candidate.archive_digest)):
        raise ArchiveSelectionConflict("release_unavailable")
    return source


class GitHubArchiveSource:
    """A public archive is a different provider, never a fallback for an OCI artifact."""

    def __init__(self, *, binary: str | None = None, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.binary = binary
        self.transport = transport

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            follow_redirects=False, trust_env=False, timeout=httpx.Timeout(5),
            limits=httpx.Limits(max_connections=8), transport=self.transport,
            headers={"User-Agent": "WayLane-BlazeCore-release-catalog", "Accept": "application/vnd.github+json"},
        )

    async def candidates(self) -> tuple[ArchiveCandidate, ...]:
        try:
            async with asyncio.timeout(12), self._client() as client:
                listed = await _potential_archives(client)
                resolved = await asyncio.gather(*(_candidate_source(client, item) for item in listed),
                                                return_exceptions=True)
        except (httpx.HTTPError, TimeoutError, ValueError) as error:
            raise ReleaseSourceUnavailable("Official public archive metadata is unavailable") from error
        if any(isinstance(candidate, BaseException) for candidate in resolved):
            raise ReleaseSourceUnavailable("Official public archive tag evidence is unavailable")
        return tuple(candidate for candidate in resolved if isinstance(candidate, ArchiveCandidate))

    async def verify(self, candidate: ArchiveCandidate) -> ArchiveArtifact:
        source = _expected_archive_source(candidate)
        binary = self.binary or shutil.which("gh", path="/usr/local/bin:/usr/bin")
        if not binary or not Path(binary).is_absolute():
            raise ArchiveSelectionConflict("archive_attestation_unverified")
        try:
            async with (
                asyncio.timeout(25),
                self._client() as client,
                _proof_workspace("waylane-blaze-archive-") as directory,
            ):
                file = directory / ARCHIVE_NAME
                await _download_archive(client, file, candidate)
                await _verify_archive_bundle(client, binary, candidate, file, source)
        except (httpx.HTTPError, OSError, TimeoutError) as error:
            raise ArchiveSelectionConflict("archive_unavailable") from error
        return _archive_artifact(candidate, source)


_archive_catalog = ArchiveCatalog(GitHubArchiveSource())


async def read_archive_catalog() -> ArchiveSnapshot:
    return await _archive_catalog.read()


async def resolve_archive_choice(release_id: str, catalog_revision: str, expected_digest: str) -> ArchiveArtifact:
    return await _archive_catalog.resolve(Selection(release_id, catalog_revision, expected_digest))
