#!/usr/bin/env python3
"""Emit a digest-bound receipt from OCI evidence gathered in the Node tag job."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from node_release_evidence import (
    RECEIPT_SCHEMA,
    WORKFLOW,
    EvidenceError,
    amd64_child,
    need,
    read_object,
    published_release,
)


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__)
    root.add_argument("--index", required=True, type=Path)
    actions = root.add_subparsers(dest="action", required=True)
    actions.add_parser("child")
    record = actions.add_parser("receipt")
    record.add_argument("--manifest", required=True, type=Path)
    record.add_argument("--image-archive", required=True, type=Path)
    record.add_argument("--image", required=True)
    record.add_argument("--source-repository", required=True)
    record.add_argument("--source-sha", required=True)
    record.add_argument("--tag", required=True)
    record.add_argument("--run-id", required=True, type=int)
    record.add_argument("--run-attempt", required=True, type=int)
    return root


def receipt_args(args: argparse.Namespace) -> dict[str, str | int]:
    return {
        "schema": RECEIPT_SCHEMA, "source_repository": args.source_repository.lower(),
        "workflow": WORKFLOW, "tag": args.tag, "source_sha": args.source_sha, "image": args.image,
        "platform": "linux/amd64", "run_id": args.run_id, "run_attempt": args.run_attempt,
    }


def main() -> int:
    args = parser().parse_args()
    try:
        if args.action == "child":
            print(amd64_child(read_object(args.index)[0]))
            return 0
        data = published_release(args.index, args.manifest, args.image_archive, receipt_args(args))
        need(isinstance(data, dict), "invalid Node release receipt")
        print(json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True))
        return 0
    except EvidenceError as err:
        print(f"Node release evidence rejected: {err}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
