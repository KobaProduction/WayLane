# Traffic history and subscription activity

WayLane keeps application records and usage in one TimescaleDB database on PostgreSQL 17.
Use the same image in development, CI and deployments. The Backend uses asyncpg.
The three hourly tables partition on bucket_start with seven-day chunks.
The extension must be available to the migration role before upgrading.
Keep the direct migration connection separate from PgBouncer transaction pooling.

- node_agent_xray_usage_hours stores per-node subscription observations.
- node_agent_blazecore_usage_hours stores accepted proxy traffic.
- node_agent_blazecore_peer_hours retains the peer, device, configuration and inbound labels.

The migration converts existing tables in place and retains their primary keys and indexes.
Provision a backup and a maintenance window for conversion of an existing cluster.
Downgrade copies the measurements back into ordinary tables and leaves the extension installed.
No automatic retention or data deletion is enabled.

Accounting runs for every verified eligible report. A positive charge updates the
subscription total and its most recent traffic timestamp in the transaction that
updates the cursor. Subscription downloads, zero deltas and duplicate reports do
not advance it. The timestamp is the panel observation time. Calendar boundaries
and display use the selected local timezone.

Existing installations with a disabled switch start with a new counter baseline.
For a peer report with gaps, that baseline waits for the next complete snapshot.
Node health remains a current snapshot. Live logs and device-event receipts
have independent storage and retention rules.
