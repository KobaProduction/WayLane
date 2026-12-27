#!/usr/bin/env python3
"""Select a monotonically increasing major.minor Node release from Git refs.

GitHub Actions supplies refs with 'git for-each-ref' on stdin. The major is
operator-owned; the minor is computed by CI, including historic three-part tags.
No Git mutation occurs here.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import re
import sys

TAG = re.compile(r"node-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:\.(0|[1-9][0-9]*)(?:[-.][A-Za-z0-9]+)*)?")
SHA = re.compile(r"[0-9a-f]{40}")
MAJOR = re.compile(r"(0|[1-9][0-9]{0,2})")


def select_version(major: int, refs: list[str], source_sha: str) -> tuple[str, bool]:
    if not (0 <= major <= 999) or not SHA.fullmatch(source_sha):
        raise ValueError("Invalid major or source SHA")
    used: set[int] = set()
    existing: list[int] = []
    for line in refs:
        fields = line.strip().split()
        if len(fields) != 2 or not SHA.fullmatch(fields[0]) or not fields[1].startswith("refs/tags/"):
            continue
        tag = fields[1].removeprefix("refs/tags/")
        parsed = TAG.fullmatch(tag)
        if not parsed or int(parsed[1]) != major:
            continue
        minor = int(parsed[2])
        if minor > 999999:
            raise ValueError("Node minor version out of range")
        used.add(minor)
        if fields[0] == source_sha and parsed[3] is None:
            existing.append(minor)
    if existing:
        return f"node-v{major}.{max(existing)}", True
    next_minor = max(used, default=0 if major == 0 else -1) + 1
    if next_minor > 999999:
        raise ValueError("Node minor version exhausted")
    return f"node-v{major}.{next_minor}", False


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--major-file", type=Path, required=True)
    parser.add_argument("--source-sha", required=True)
    args = parser.parse_args()
    raw = args.major_file.read_text(encoding="ascii").strip()
    if not MAJOR.fullmatch(raw):
        parser.error("VERSION_MAJOR must be a canonical integer from 0 to 999")
    try:
        tag, already = select_version(int(raw), list(sys.stdin), args.source_sha)
    except ValueError as exc:
        parser.error(str(exc))
    print("tag=" + tag)
    print("version=" + tag.removeprefix("node-v"))
    print("already_released=" + str(already).lower())


if __name__ == "__main__":
    main()
