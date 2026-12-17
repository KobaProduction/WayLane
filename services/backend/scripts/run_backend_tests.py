"""Discover the required backend suite without a per-change CI file list.

Keep the previously required tests, audited boundary suites, and every test
module added or changed since the backend work started. Untouched older tests
that are not pinned remain available via --all.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path, PurePosixPath

BACKEND = Path(__file__).resolve().parents[1]
PLAN = BACKEND / "tests" / "ci-test-plan.json"


def git_paths(*args: str) -> set[str]:
    result = subprocess.run(
        ["git", *args], cwd=BACKEND, capture_output=True, check=True, encoding="utf-8"
    )
    return {path for path in result.stdout.split("\0") if path}


def discover_required() -> list[str]:
    policy = json.loads(PLAN.read_text(encoding="utf-8"))
    paths = sorted(
        path for path in git_paths("ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "tests")
        if path.startswith("tests/") and PurePosixPath(path).match("test_*.py") and (BACKEND / path).is_file()
    )
    if any("\n" in path or "\r" in path for path in paths):
        raise SystemExit("Backend test paths must not contain newlines")
    repository = Path(
        subprocess.check_output(["git", "rev-parse", "--show-toplevel"], cwd=BACKEND, encoding="utf-8").strip()
    ).resolve()
    prefix = BACKEND.relative_to(repository).as_posix()
    hashes = subprocess.run(
        ["git", "hash-object", "--stdin-paths"],
        cwd=repository,
        input="".join(f"{prefix}/{path}\n" for path in paths).encode(),
        capture_output=True,
        check=True,
    ).stdout.decode().splitlines()
    # Store only previously optional blobs. An absent path or an edited older
    # file is mandatory without needing the reference commit in this clone.
    optional = policy["untouched_older_only"]
    tests = {path for path, digest in zip(paths, hashes, strict=True) if optional.get(path) != digest}
    for path in (*policy["previous_required"], *policy["required_boundary_suites"]):
        if not (BACKEND / path).is_file():
            raise SystemExit(f"Required backend test file is missing: {path}")
        tests.add(path)
    return sorted(tests)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true", help="Also include untouched legacy modules")
    parser.add_argument("--postgres", action="store_true", help="Run required disposable PostgreSQL tests only")
    parser.add_argument("--list", action="store_true", help="Print required test files without running")
    parser.add_argument("--shard-index", type=int, default=0)
    parser.add_argument("--shard-count", type=int, default=1)
    args = parser.parse_args()
    tests = ["tests"] if args.all else discover_required()
    if args.list:
        print("\n".join(tests))
        return 0
    if not tests:
        parser.error("No backend test modules discovered")
    options = [
        "-q", "-ra", "--tb=short", "--backend-ci", "--strict-markers",
        "--shard-index", str(args.shard_index), "--shard-count", str(args.shard_count),
        "-m", "postgres" if args.postgres else "not postgres",
    ]
    if args.postgres:
        options.append("--require-postgres")
    return subprocess.run([sys.executable, "-m", "pytest", *options, *tests], cwd=BACKEND, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
