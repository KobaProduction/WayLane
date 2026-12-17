"""Reject new backend Ruff findings without rewriting files or suppressing whole rules."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from collections import Counter
from collections.abc import Iterator
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
BASELINE = Path(__file__).with_name("ruff-baseline.json")
# Leave space below the Windows CreateProcessW limit (32,767 UTF-16 units).
RUFF_COMMAND_LIMIT = 24_000

type Finding = tuple[str, str, str, str]


def fingerprints(diagnostics: list[dict], root: Path = BACKEND) -> Counter[Finding]:
    findings: Counter[Finding] = Counter()
    sources: dict[Path, list[str]] = {}
    for item in diagnostics:
        path = Path(item["filename"]).resolve()
        if path not in sources:
            sources[path] = path.read_text(encoding="utf-8-sig").splitlines()
        row = item["location"]["row"]
        # The exact line must still match; insertions above it are harmless.
        anchor = hashlib.sha256(sources[path][row - 1].strip().encode()).hexdigest()
        findings[(path.relative_to(root).as_posix(), item["code"], item["message"], anchor)] += 1
    return findings


def command_units(arguments: list[str]) -> int:
    return len(subprocess.list2cmdline(arguments).encode("utf-16-le", errors="surrogatepass")) // 2


def ruff_commands(prefix: list[str], paths: list[str]) -> Iterator[list[str]]:
    # Count Windows quoting and separators; each file still reaches Ruff exactly once.
    base = command_units(prefix) + 1  # Include the terminating NUL.
    count = base
    batch: list[str] = []
    for path in paths:
        cost = command_units([path]) + 1
        if base + cost > RUFF_COMMAND_LIMIT:
            raise ValueError(f"Ruff argument exceeds the command limit: {path}")
        if count + cost > RUFF_COMMAND_LIMIT:
            yield [*prefix, *batch]
            batch, count = [], base
        batch.append(path)
        count += cost
    if batch:
        yield [*prefix, *batch]


def lint(root: Path = BACKEND, paths: list[str] | None = None) -> int:
    prefix = [
        sys.executable, "-m", "ruff", "check", "--no-fix", "--no-cache", "--force-exclude",
        "--output-format", "json", "--",
    ]
    actual: Counter[Finding] = Counter()
    for argv in ruff_commands(prefix, ["."] if paths is None else paths):
        result = subprocess.run(argv, cwd=root, capture_output=True, check=False)
        if result.returncode not in (0, 1):
            print(result.stderr.decode(errors="replace").strip(), file=sys.stderr)
            return result.returncode
        actual.update(fingerprints(json.loads(result.stdout), root))
    baseline = json.loads((root / "scripts" / BASELINE.name).read_text(encoding="utf-8"))
    ordinary = Counter({tuple(entry[:4]): entry[4] for entry in baseline["findings"]})
    if paths is not None:
        checked = set(paths)
        ordinary = Counter({finding: count for finding, count in ordinary.items() if finding[0] in checked})
    new = actual - ordinary
    for (path, rule, message, anchor), count in sorted(new.items()):
        print(f"NEW {path}: {rule} {message} ({anchor[:12]}, {count})", file=sys.stderr)
    print(
        f"Backend Ruff: {sum((actual & ordinary).values())} exact legacy findings, "
        f"{sum((ordinary - actual).values())} retired, {sum(new.values())} new."
    )
    return 1 if new else 0


if __name__ == "__main__":
    raise SystemExit(lint())
