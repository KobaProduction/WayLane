"""Compare a recorded schema revision with the image's Alembic head; no DB writes or connection."""
import argparse
from pathlib import Path

from alembic.script import ScriptDirectory

MIGRATIONS = Path(__file__).resolve().parents[1] / "app" / "db" / "migrations"


def require_same_schema(database_revision: str, migrations: Path = MIGRATIONS) -> str:
    (head,) = ScriptDirectory(str(migrations)).get_heads()
    if database_revision != head:
        raise ValueError(f"database at {database_revision}, candidate startup at {head}; app-only rollback blocked")
    return head


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database_revision", help="revision verified on a consistent restored backup")
    args = parser.parse_args()
    try:
        head = require_same_schema(args.database_revision)
    except ValueError as error:
        parser.exit(1, f"Rollback blocked: {error}\n")
    print(f"Same schema ({head}); a successful restored-backup rehearsal is still required")


if __name__ == "__main__":
    main()
