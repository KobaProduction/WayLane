# WayLane schema recovery rehearsal

Use this procedure before approving a rollback after a schema change. It
does not authorize a live restore, migration, rollout, or node operation.

## What the repository gate proves

The regular offline Backend suite includes
[the MCP restore rehearsal](../services/backend/tests/test_mcp_restore_rehearsal.py).
It creates its own SQLite database and an independent pre-MCP and post-MCP
copy using SQLite's backup API. It runs the normal startup migration phase,
Alembic upgrade to head, against the copies. It checks that:

- The pre-MCP bundle can reopen the pre-MCP copy and a forward upgrade
  preserves an existing encrypted configuration.
- The pre-MCP bundle is incompatible with the post-MCP copy. Even a direct
  migration attempt fails without changing the schema, the encrypted
  configuration or either of the two synthetic proposal receipts.
- The matching current bundle can reopen the restored copy without changing
  those records or the revision, and the original remains untouched.

The required disposable PostgreSQL suite also includes
[the PostgreSQL clone rehearsal](../services/backend/tests/test_mcp_restore_rehearsal_postgres.py).
It uses only the explicit loopback CI database and role; the role needs to be
able to create fresh fixture databases. It allocates a generated empty database
from template0, clones only its own closed synthetic database, and repeats the
migration phase and recovery assertions on that clone. It compares revision,
schema/index definitions, the saved encrypted configuration and pending/applied
receipts using read-only canary queries. Cleanup drops only databases created
by the fixture and does not use a forced drop.

The automation tests the migration boundary and database-clone continuity.
It does not test a PostgreSQL dump/restore archive, whole-image startup, or
compatibility of an actual historical image. Those are separate operator checks.

## PostgreSQL and image acceptance, outside the live resources

1. **Identify the candidate.** Record the full component commits, image
   digests, database engine major and recorded source schema revision. A
   previous component image can be paired with the current one only where the
   API contract is compatible. An image that cannot load the current schema
   is not eligible. In particular, the pre-MCP Alembic bundle at ca8ca5f
   does not recognize 1a6c837b572d.
2. **Use a disposable target.** Use a new isolated PostgreSQL instance of the
   deployment major version with its own storage and role. Restore a
   consistent snapshot of a synthetic database to a new database on that
   instance. Do not copy the deployment DSN, dump live records for the test,
   use a shared database volume, or open any route to live nodes, webhook
   targets or telemetry. Keep the synthetic source and its backup separate
   from the restored database.
3. **Record the reference before boot.** Read the actual Alembic revision on
   the isolated restore. Record counts and known synthetic IDs/revisions for
   subscriptions and usage, saved core configurations, pending and decided
   MCP proposals, and outstanding device notifications if they exist at that
   revision. Check the restored reference against the source reference and
   explicitly mark inapplicable tables. Record only non-sensitive canaries
   and outcomes, not keys, payloads or subscription URLs.
4. **Fence startup by schema.** Use the offline checker in
   [the deployment runbook](README.md#schema-aware-rollback-and-data-continuity)
   with the recorded revision and the exact candidate's migration files.
   If a plain old image is incompatible, stop. A forward fix or a separately
   built old-behavior recovery image must carry the current migration bundle;
   it must pass this rehearsal in its own right. Do not downgrade, restamp or
   edit the restored revision to force a pass.
5. **Boot the exact candidate on the restore.** Use its normal API entrypoint,
   the isolated restore DSN and a synthetic scoped account. Check health and
   real authorized read-only requests for subscriptions, history, saved
   configurations and proposal state as applicable. Assert one unauthorized
   request is still rejected. Recheck the recorded reference after startup:
   same revision, same rows/decisions and no unexpected traffic, proposal
   application or notification delivery. Do not run mutation requests as a
   smoke test. Save the candidate digest, restored revision and pass/fail per
   canary. Destroy only the disposable sandbox once the receipt is retained.

If any result is missing, if the only available evidence is green CI or HTTP
health, or if the application requires traffic to protected resources, leave
recovery unverified. Any live recovery is a separate operator-approved action.
