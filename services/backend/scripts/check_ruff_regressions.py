"""Reject new backend Ruff findings without rewriting files or suppressing whole rules."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tokenize
from collections import Counter
from collections.abc import Iterator
from io import BytesIO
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


def ruff_source_files(root: Path, paths: list[str] | None) -> Iterator[Path]:
    prefix = [sys.executable, "-m", "ruff", "check", "--no-cache", "--force-exclude", "--show-files", "--"]
    for argv in ruff_commands(prefix, ["."] if paths is None else paths):
        result = subprocess.run(argv, cwd=root, capture_output=True, check=True)
        for filename in result.stdout.splitlines():
            yield root / os.fsdecode(filename)


def has_shebang(content: bytes) -> bool:
    if b"#!" not in content:
        return False
    try:
        # Match Ruff's comment-token check, not examples inside Python strings.
        tokens = tokenize.tokenize(BytesIO(content).readline)
        return any(token.type == tokenize.COMMENT and token.string.startswith("#!") for token in tokens)
    except (SyntaxError, UnicodeDecodeError, tokenize.TokenError):
        # The unchanged native Ruff gate reports unparseable source.
        return False


def lint_git_modes(root: Path, paths: list[str] | None, modes: dict[str, str]) -> int:
    """Check EXE001/EXE002 from Git modes even where Ruff cannot trust filesystem permissions."""
    checked = failures = 0
    for path in ruff_source_files(root, paths):
        name = path.relative_to(root).as_posix()
        mode = modes.get(name)
        if path.suffix != ".py" or mode not in {"100644", "100755"}:
            continue
        checked += 1
        shebang = has_shebang(path.read_bytes())
        if shebang == (mode == "100755"):
            continue
        rule = "EXE001" if shebang else "EXE002"
        problem = "shebang in non-executable Git file" if shebang else "executable Git file has no shebang"
        print(f"Git mode {name}: {rule} {problem} ({mode})", file=sys.stderr)
        failures += 1
    print(f"Backend Git executable modes: {checked} checked, {failures} mismatches.")
    return int(bool(failures))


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
