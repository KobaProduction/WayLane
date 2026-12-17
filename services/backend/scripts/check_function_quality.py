"""Enforce WayLane's configured Python cognitive complexity and body size limits."""

from __future__ import annotations

import argparse
import ast
import bisect
import hashlib
import io
import json
import tokenize
import tomllib
from dataclasses import asdict, dataclass
from pathlib import Path

from complexipy import code_complexity

BACKEND = Path(__file__).resolve().parents[1]
FUNCTION = (ast.FunctionDef, ast.AsyncFunctionDef)
FUNCTION_EXPRESSION = (*FUNCTION, ast.Lambda)
LEGACY_MANIFEST = "app/db/migrations/legacy_history_sha256.json"
LEGACY_MANIFEST_DIGEST = "c355c70293949cf337957a29a0f53856c15134d72a89cc7a969728581f4fdfc6"
PUBLISHED_MANIFEST = "app/db/migrations/published_waylane_history_sha256.json"
PUBLISHED_MANIFEST_DIGEST = "93184a698080d68b0dda246c53f05d76678d2fd0a69a5ae0145fea99f9487119"
GENERATED = frozenset({"app/controlpb/control_pb2.py"})
NON_CODE = frozenset(
    {
        tokenize.ENCODING,
        tokenize.ENDMARKER,
        tokenize.NEWLINE,
        tokenize.NL,
        tokenize.INDENT,
        tokenize.DEDENT,
        tokenize.COMMENT,
    }
)


@dataclass(frozen=True)
class Limits:
    complexity: int
    body_lines: int


def read_limits(root: Path) -> Limits:
    with (root / "pyproject.toml").open("rb") as stream:
        tool = tomllib.load(stream)["tool"]
    cognitive = tool["complexipy"]
    if cognitive.get("no-ignore") is not True:
        raise ValueError("WayLane cognitive lint must disable inline ignore directives")
    limits = Limits(cognitive["max-complexity-allowed"], tool["waylane"]["quality"]["max-function-body-lines"])
    if any(type(limit) is not int or limit < 1 for limit in (limits.complexity, limits.body_lines)):
        raise ValueError("WayLane function limits must be positive integers")
    return limits


@dataclass(frozen=True)
class Measurement:
    path: str
    function: str
    line: int
    complexity: int
    body_lines: int

    def exceeds_limit(self, limits: Limits) -> bool:
        return self.complexity > limits.complexity or self.body_lines > limits.body_lines


def docstring_node(body: list[ast.stmt]) -> ast.Expr | None:
    if body and isinstance(body[0], ast.Expr):
        value = body[0].value
        if isinstance(value, ast.Constant) and isinstance(value.value, str):
            return body[0]
    return None


class FunctionBodies:
    def __init__(self, text: str, tree: ast.Module) -> None:
        self.lines = text.splitlines()
        self.tokens = list(tokenize.generate_tokens(io.StringIO(text).readline))
        self.starts = [token.start for token in self.tokens]
        self.indent_ends = self.pair_indents()
        self.docstrings = self.docstring_ranges(tree)

    def pair_indents(self) -> dict[int, int]:
        stack: list[int] = []
        pairs: dict[int, int] = {}
        for index, token in enumerate(self.tokens):
            if token.type == tokenize.INDENT:
                stack.append(index)
            elif token.type == tokenize.DEDENT:
                pairs[stack.pop()] = index
        return pairs

    def docstring_ranges(self, tree: ast.Module) -> list[tuple[tuple[int, int], tuple[int, int]]]:
        ranges = []
        for node in ast.walk(tree):
            if isinstance(node, (ast.Module, ast.ClassDef, *FUNCTION)) and (doc := docstring_node(node.body)):
                ranges.append((self.position(doc), self.position(doc, end=True)))
        return sorted(ranges)

    def position(self, node: ast.AST, *, end: bool = False) -> tuple[int, int]:
        row, byte = (node.end_lineno, node.end_col_offset) if end else (node.lineno, node.col_offset)
        # AST offsets are UTF-8 bytes; tokenize offsets are Unicode characters.
        return row, len(self.lines[row - 1].encode()[:byte].decode())

    def bounds(self, node: ast.AST) -> tuple[int, int]:
        if isinstance(node, ast.Lambda):
            return self.lambda_bounds(node)
        # Colons in type annotations, defaults, and lambda defaults are inside nesting.
        first = bisect.bisect_left(self.starts, self.position(node))
        brackets = 0
        for i in range(first, len(self.tokens)):
            item = self.tokens[i]
            if item.type != tokenize.OP:
                continue
            if item.string in {"(", "[", "{"}:
                brackets += 1
            elif item.string in {")", "]", "}"}:
                brackets -= 1
            elif item.string == ":" and not brackets:
                return self.suite(i + 1)
        raise ValueError(f"No function header colon at line {node.lineno}")

    def lambda_bounds(self, node: ast.Lambda) -> tuple[int, int]:
        first = bisect.bisect_left(self.starts, self.position(node))
        expression = bisect.bisect_left(self.starts, self.position(node.body))
        colon = next(i for i in range(expression - 1, first, -1) if self.tokens[i].string == ":")
        return colon + 1, bisect.bisect_left(self.starts, self.position(node, end=True))

    def suite(self, start: int) -> tuple[int, int]:
        end = next(i for i in range(start, len(self.tokens)) if self.tokens[i].type == tokenize.NEWLINE)
        if any(token.type not in NON_CODE for token in self.tokens[start:end]):
            return start, end
        indent = next(i for i in range(end + 1, len(self.tokens)) if self.tokens[i].type == tokenize.INDENT)
        return indent + 1, self.indent_ends[indent]

    def count(self, node: ast.AST) -> int:
        start, stop = self.bounds(node)
        occupied: set[int] = set()
        for token in self.tokens[start:stop]:
            if token.type not in NON_CODE and token.string != ";" and not self.in_docstring(token):
                occupied.update(
                    token.start[0] + offset for offset, line in enumerate(token.string.splitlines()) if line.strip()
                )
        return len(occupied)

    def in_docstring(self, token: tokenize.TokenInfo) -> bool:
        index = bisect.bisect_right(self.docstrings, (token.start, (float("inf"), 0))) - 1
        return index >= 0 and token.end <= self.docstrings[index][1]


def measure(source: str, path: str) -> list[Measurement]:
    root = ast.parse(source, filename=path)
    bodies = FunctionBodies(source, root)
    functions = [node for node in ast.walk(root) if isinstance(node, FUNCTION_EXPRESSION)]
    reported = complexity_by_location(source)
    return [measure_function(node, bodies, path, reported) for node in functions]


def complexity_by_location(source: str) -> dict[tuple[int, str], int]:
    return {
        (entry.line_start, entry.name.rsplit("::", 1)[-1]): entry.complexity
        for entry in code_complexity(source, no_ignore=True, with_plans=False).functions
    }


def standalone_complexity(node: ast.AST) -> int:
    if isinstance(node, ast.Lambda):
        source = "def lambda_body():\n    return " + ast.unparse(node.body) + "\n"
    else:
        source = ast.unparse(node)
    return code_complexity(source, no_ignore=True, with_plans=False).functions[0].complexity


def measure_function(node: ast.AST, bodies: FunctionBodies, path: str, reported: dict) -> Measurement:
    name = getattr(node, "name", "<lambda>")
    start = min((node.lineno, *(item.lineno for item in getattr(node, "decorator_list", []))))
    cognitive = reported.get((start, name))
    # Complexipy folds a local closure into its parent; also check it as a standalone
    # function. For a lambda, analyse the same expression as a named function body.
    if cognitive is None:
        cognitive = standalone_complexity(node)
    return Measurement(path, name, node.lineno, cognitive, bodies.count(node))


def _check_manifest(content: bytes, digest: str, label: str) -> dict:
    manifest = json.loads(content)
    canonical = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
    if hashlib.sha256(canonical).hexdigest() != digest:
        raise ValueError(f"Frozen {label} migration manifest changed")
    return manifest


def historical_migrations(content: bytes) -> dict[str, str]:
    manifest = _check_manifest(content, LEGACY_MANIFEST_DIGEST, "upstream")
    return {f"app/db/migrations/versions/{name}": checksum for name, checksum in manifest.items()}


def published_migrations(content: bytes) -> dict[str, str]:
    # The canonical digest pins both the exact Git base and every listed blob's digest;
    # neither a local branch pointer nor the scope of lint findings changes this archive.
    return _check_manifest(content, PUBLISHED_MANIFEST_DIGEST, "published WayLane")["sha256"]


def archived_migrations(root: Path) -> dict[str, str]:
    return historical_migrations((root / LEGACY_MANIFEST).read_bytes()) | published_migrations(
        (root / PUBLISHED_MANIFEST).read_bytes()
    )


def verify_archived_files(root: Path, archive: dict[str, str]) -> None:
    for name, checksum in archive.items():
        path = root / name
        if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
            raise ValueError(f"Published or upstream migration differs from its frozen Git blob: {name}")


def source_paths(root: Path, paths: list[Path] | None, archive: dict[str, str]) -> list[Path]:
    ignored = GENERATED | archive.keys()
    candidates = (
        child
        for path in (paths if paths is not None else [root / "app"])
        for child in (path.rglob("*.py") if path.is_dir() else [path])
    )
    return sorted(
        {path for path in candidates if path.suffix == ".py" and path.relative_to(root).as_posix() not in ignored}
    )


def lint(root: Path = BACKEND, paths: list[Path] | None = None, *, as_json: bool = False) -> int:
    limits = read_limits(root)
    archive = archived_migrations(root)
    if paths is None:
        verify_archived_files(root, archive)
    scanned = [
        item
        for path in source_paths(root, paths, archive)
        for item in measure(path.read_text(encoding="utf-8-sig"), path.relative_to(root).as_posix())
    ]
    findings = sorted((item for item in scanned if item.exceeds_limit(limits)), key=lambda item: (item.path, item.line))
    if as_json:
        print(json.dumps([asdict(item) for item in findings]))
    else:
        for item in findings:
            print(
                f"{item.path}:{item.line} {item.function}: "
                f"cognitive {item.complexity}/{limits.complexity}, body lines {item.body_lines}/{limits.body_lines}"
            )
        print(
            f"Backend function quality: {len(scanned)} checked, {len(findings)} over limit "
            f"({sum(item.complexity > limits.complexity for item in findings)} cognitive; "
            f"{sum(item.body_lines > limits.body_lines for item in findings)} size)."
        )
    return int(bool(findings))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="Emit violation records as JSON")
    parser.add_argument("--root", type=Path, default=BACKEND, help="Backend source root")
    parser.add_argument("paths", type=Path, nargs="*", help="Specific Python files or directories under the root")
    args = parser.parse_args()
    root = args.root.resolve()
    paths = [path.resolve() if path.exists() else (root / path).resolve() for path in args.paths]
    return lint(root, paths or None, as_json=args.json)


if __name__ == "__main__":
    raise SystemExit(main())
