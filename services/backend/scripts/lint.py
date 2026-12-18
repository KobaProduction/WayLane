"""WayLane backend lint entry point: use the same policy for full and staged checks."""

from __future__ import annotations

import argparse
import os
import subprocess
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory

import check_function_quality
import check_ruff_regressions

BACKEND = Path(__file__).resolve().parents[1]
PREFIX = "services/backend/"
CONFIG = frozenset(
    {
        "pyproject.toml",
        "scripts/ruff-baseline.json",
        check_function_quality.LEGACY_MANIFEST,
        check_function_quality.PUBLISHED_MANIFEST,
    }
)


def git(repo: Path, *args: str, data: bytes | None = None) -> bytes:
    return subprocess.run(["git", "-C", str(repo), *args], input=data, capture_output=True, check=True).stdout


def filenames(raw: bytes) -> list[str]:
    return [os.fsdecode(entry) for entry in raw.split(b"\0") if entry]


def index(repo: Path) -> dict[str, tuple[str, str]]:
    by_name = {}
    for entry in filenames(git(repo, "ls-files", "--stage", "-z", "--", PREFIX)):
        metadata, name = entry.split("\t", 1)
        mode, digest, stage = metadata.split()
        if stage == "0":
            by_name[name.removeprefix(PREFIX)] = mode, digest
    return by_name


def changed_files(repo: Path) -> list[str]:
    return [
        name.removeprefix(PREFIX)
        for name in filenames(git(repo, "diff", "--cached", "--name-only", "--no-renames", "-z", "--", PREFIX))
    ]


def changed_python(entries: dict[str, tuple[str, str]], changed: list[str]) -> list[str]:
    if CONFIG.intersection(changed):
        missing = CONFIG.difference(entries)
        if missing:
            raise ValueError(f"Missing staged lint config: {sorted(missing)}")
        changed = list(entries)
    return sorted(name for name in changed if name.endswith(".py") and name in entries)


def exact_blobs(repo: Path, files: dict[str, str]):
    packed = git(repo, "cat-file", "--batch", data="".join(f"{digest}\n" for digest in files.values()).encode())
    position = 0
    for name, digest in files.items():
        end = packed.index(b"\n", position)
        actual, kind, size = packed[position:end].decode().split()
        if actual != digest or kind != "blob":
            raise ValueError(f"{name}: index object is not the expected blob")
        position = end + 1 + int(size)
        yield name, packed[end + 1 : position]
        position += 1


def indexed_package_markers(paths: list[str], entries: dict[str, tuple[str, str]]) -> set[str]:
    """Retain package context for Ruff without expanding the selected lint targets."""
    return {
        marker
        for path in paths
        for parent in PurePosixPath(path).parents
        if (marker := (parent / "__init__.py").as_posix()) in entries
    }


def write_snapshot(repo: Path, root: Path, paths: list[str], entries: dict[str, tuple[str, str]]) -> None:
    # Ruff recognizes root modules and packages as first-party by file presence.
    # Mirror their index blobs for discovery, without linting any additional targets.
    root_imports = {
        name for name in entries
        if ("/" not in name and name.endswith(".py")) or (name.count("/") == 1 and name.endswith("/__init__.py"))
    }
    files = {}
    for name in sorted(set(paths) | CONFIG | root_imports | indexed_package_markers(paths, entries)):
        mode, digest = entries[name]
        if mode not in {"100644", "100755"}:
            raise ValueError(f"{name}: staged lint inputs must be regular files")
        files[name] = digest
    for name, blob in exact_blobs(repo, files):
        path = (root / PurePosixPath(name)).resolve()
        if not path.is_relative_to(root):
            raise ValueError(f"{name}: staged path escapes the lint snapshot")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(blob)
        # Native Ruff also needs to see the staged mode when the host supports it.
        if os.name == "posix":
            path.chmod(0o755 if entries[name][0] == "100755" else 0o644)


def lint(root: Path, entries: dict[str, tuple[str, str]], paths: list[str] | None = None) -> int:
    ruff = check_ruff_regressions.lint(root, paths)
    modes = {name: mode for name, (mode, _) in entries.items()}
    git_modes = check_ruff_regressions.lint_git_modes(root, paths, modes)
    app = [root / path for path in paths if path.startswith("app/")] if paths is not None else None
    quality = check_function_quality.lint(root, app)
    return max(ruff, git_modes, quality)


def verify_staged_history(repo: Path, changed: list[str]) -> None:
    legacy = check_function_quality.LEGACY_MANIFEST
    published = check_function_quality.PUBLISHED_MANIFEST
    if not any(path in {legacy, published} or path.startswith("app/db/migrations/versions/") for path in changed):
        return
    upstream = check_function_quality.historical_migrations(git(repo, "show", f":0:{PREFIX}{legacy}"))
    waylane = check_function_quality.published_migrations(git(repo, "show", f":0:{PREFIX}{published}"))
    if altered := (upstream.keys() | waylane.keys()).intersection(changed):
        raise ValueError(f"Staged revision history is immutable: {sorted(altered)}")


def staged(repo: Path) -> int:
    changed = changed_files(repo)
    verify_staged_history(repo, changed)
    entries = index(repo)
    paths = changed_python(entries, changed)
    if not paths:
        return 0
    with TemporaryDirectory(prefix="waylane-staged-lint-") as directory:
        root = Path(directory).resolve()
        write_snapshot(repo, root, paths, entries)
        return lint(root, entries, paths)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--staged", action="store_true", help="Lint exact Git index bytes")
    args = parser.parse_args()
    repo = BACKEND.parents[1]
    return staged(repo) if args.staged else lint(BACKEND, index(repo))


if __name__ == "__main__":
    raise SystemExit(main())
