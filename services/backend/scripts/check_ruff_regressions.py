"""Reject new backend Ruff findings without rewriting files or suppressing whole rules."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
BASELINE = Path(__file__).with_name("ruff-baseline.json")

type Finding = tuple[str, str, str, str]


def fingerprints(diagnostics: list[dict]) -> Counter[Finding]:
    findings: Counter[Finding] = Counter()
    sources: dict[Path, list[str]] = {}
    for item in diagnostics:
        path = Path(item["filename"]).resolve()
        if path not in sources:
            sources[path] = path.read_text(encoding="utf-8-sig").splitlines()
        row = item["location"]["row"]
        # The exact line must still match; insertions above it are harmless.
        anchor = hashlib.sha256(sources[path][row - 1].strip().encode()).hexdigest()
        findings[(path.relative_to(BACKEND).as_posix(), item["code"], item["message"], anchor)] += 1
    return findings


def main() -> int:
    result = subprocess.run(
        [sys.executable, "-m", "ruff", "check", "--no-fix", "--output-format", "json", "."],
        cwd=BACKEND,
        capture_output=True,
        check=False,
    )
    if result.returncode not in (0, 1):
        print(result.stderr.decode(errors="replace").strip(), file=sys.stderr)
        return result.returncode
    baseline = json.loads(BASELINE.read_text(encoding="utf-8"))
    ordinary = Counter({tuple(entry[:4]): entry[4] for entry in baseline["findings"]})
    actual = fingerprints(json.loads(result.stdout))
    new = actual - ordinary
    for (path, rule, message, anchor), count in sorted(new.items()):
        print(f"NEW {path}: {rule} {message} ({anchor[:12]}, {count})", file=sys.stderr)
    print(
        f"Backend Ruff: {sum((actual & ordinary).values())} exact legacy findings, "
        f"{sum((ordinary - actual).values())} retired, {sum(new.values())} new."
    )
    return 1 if new else 0


if __name__ == "__main__":
    raise SystemExit(main())
