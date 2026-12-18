"""Compare a recorded schema revision with the candidate startup head; never import migrations."""
import argparse
import ast
from pathlib import Path

MIGRATIONS = Path(__file__).resolve().parents[1] / "app" / "db" / "migrations"


def declarations(script: Path) -> tuple[str, tuple[str, ...]]:
    headers = {}
    for statement in ast.parse(script.read_text(encoding="utf-8-sig"), filename=str(script)).body:
        if isinstance(statement, ast.Assign):
            targets = statement.targets
        elif isinstance(statement, ast.AnnAssign):
            targets = [statement.target]
        else:
            continue
        for target in targets:
            if isinstance(target, ast.Name) and target.id in {"revision", "down_revision"}:
                headers[target.id] = ast.literal_eval(statement.value)
    if set(headers) != {"revision", "down_revision"} or not isinstance(headers["revision"], str):
        raise ValueError(f"{script.name}: invalid migration header")
    parent = headers["down_revision"]
    parents = (parent,) if isinstance(parent, str) else (() if parent is None else parent)
    if not isinstance(parents, tuple) or not all(isinstance(item, str) for item in parents):
        raise ValueError(f"{script.name}: invalid down_revision")
    return headers["revision"], parents


def migration_head(migrations: Path) -> str:
    chain = {}
    for script in sorted((migrations / "versions").glob("*.py")):
        if script.name != "__init__.py":
            revision, parents = declarations(script)
            if revision in chain:
                raise ValueError(f"duplicate revision {revision}")
            chain[revision] = parents
    parent_ids = {parent for parents in chain.values() for parent in parents}
    heads = chain.keys() - parent_ids
    if len(heads) != 1 or parent_ids - chain.keys():
        raise ValueError("candidate must have one head and all predecessor revisions")
    (head,) = heads
    verify_lineage(head, chain)
    return head


def verify_lineage(head: str, chain: dict[str, tuple[str, ...]]) -> None:
    seen, active = set(), set()

    def visit(revision):
        if revision in active:
            raise ValueError("candidate has cyclic migrations")
        if revision not in seen:
            active.add(revision)
            for parent in chain[revision]:
                visit(parent)
            active.remove(revision)
            seen.add(revision)

    visit(head)
    if seen != chain.keys():
        raise ValueError("candidate has disconnected migrations")


def require_same_schema(database_revision: str, migrations: Path = MIGRATIONS) -> str:
    head = migration_head(migrations)
    if database_revision != head:
        raise ValueError(f"database at {database_revision}, candidate startup at {head}; app-only rollback blocked")
    return head


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database_revision", help="revision verified on a consistent restored backup")
    parser.add_argument("--migrations", type=Path, default=MIGRATIONS, help="trusted candidate migration directory")
    args = parser.parse_args()
    try:
        head = require_same_schema(args.database_revision, args.migrations)
    except (OSError, ValueError, SyntaxError) as error:
        parser.exit(1, f"Rollback blocked: {error}\n")
    print(f"Same schema ({head}); a successful restored-backup rehearsal is still required")


if __name__ == "__main__":
    main()
