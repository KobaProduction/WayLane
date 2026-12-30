"""Read the public projection of a WGDashboard backup from stdin. Dry run by default."""

import argparse
import asyncio
import json
import sys
from datetime import datetime
from uuid import UUID

from compose_db_entrypoint import configure_database_url_from_components


async def run() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--admin-id", type=int, required=True)
    parser.add_argument("--node", type=UUID, required=True)
    parser.add_argument("--inbound", required=True)
    parser.add_argument("--snapshot-at", type=datetime.fromisoformat, required=True)
    parser.add_argument("--note", required=True)
    parser.add_argument("--history", action="store_true")
    parser.add_argument("--apply", action="store_true")
    await process(parser.parse_args())


async def process(args: argparse.Namespace) -> None:
    configure_database_url_from_components()
    from app.db.base import SessionLocal
    from app.wireguard_import.adapters import ImportTarget, import_devices

    target = ImportTarget(args.admin_id, args.node, args.inbound, args.snapshot_at, args.history, args.note)
    rows = json.load(sys.stdin)
    async with SessionLocal() as db:
        subject = await import_devices(db, target, rows)
        if args.apply:
            await db.commit()
        else:
            await db.rollback()
    print("Imported" if args.apply else "Dry run", len(rows), "static peers", str(subject) if args.apply else "")


if __name__ == "__main__":
    try:
        asyncio.run(run())
    except Exception as error:
        sys.exit(f"Import failed ({type(error).__name__})")
