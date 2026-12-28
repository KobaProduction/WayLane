# Usage-history storage boundary (#34)

**Decision:** keep current storage and behaviour for this refactor. Prepare an
additive, independently backed-up usage store as a separate project. The
first storage candidate is PostgreSQL with time-based partitions in a separate
database; compare plain partitioning with TimescaleDB on the same disposable
data before adding an extension or a second database engine. Don't put panel
accounts, entitlements, link secrets, or live limits in that analytics store.

## Why this differs from upstream

[PasarGuard #582](https://github.com/PasarGuard/panel/issues/582) defines richer
statistics. Its [retention work](https://github.com/PasarGuard/panel/pull/801)
and [coarser historical buckets](https://github.com/PasarGuard/panel/pull/1134)
are useful precedents for explicit policy and rollups, not evidence that
WayLane needs to alter access settings, lose existing facts, or install a
different database now. PasarGuard's notification queue and WayLane's
device-event receipt ledger are also different workloads; don't copy
message-discard behaviour into either usage storage or the receipt ledger.

## Current separation (intentional)

- **Resource health:** the SQL registration row `node_agent_registrations`
  keeps only the latest `machine_metrics` JSON report for that Node. The
  report's receipt time and the separate heartbeat timestamp are not a
  series. The inherited `node_stats` model has no active WayLane collector
  or explorer; we do not claim historical rows are absent or remove them.
  Do not persist a CPU/RAM time series.
- **Measured traffic:** legacy `node_usages` has direction for a Node and
  `node_subscription_usages` provides total use only; don't invent a split
  from that archive. The current Xray path stores UTC-hour directional
  facts in `node_agent_xray_usage_hours` by Node/subscription/bucket and
  reads separate counters from `node_agent_xray_usage_cursors`. BlazeCore
  epoch diagnostics stay separate. Confirmed directional deltas are stored
  in `node_agent_blazecore_usage_hours` under the same UTC boundaries.
  Ranking combines both sources without estimating missing periods.
  Scoped cumulative baselines live in `node_agent_blazecore_scope_cursors` and
  are invalidated when the accounting switch changes. #34 concerns measured history only.
- **Control events:** `node_agent_events` is sanitized metadata in the
  same application DB. The existing writer keeps the newest 1,000 per
  Node; the authorized interface reads at most 500, not the whole stored
  history or raw core output. Optional OTLP is a different sink. This
  refactor does not add a log archive or change its retention.

PasarGuard [stable node statistics collection](https://github.com/PasarGuard/panel/blob/2b75db15/app/jobs/node_stats.py)
optionally writes PostgreSQL resource samples, independently of live
statistics and [optional retention](https://github.com/PasarGuard/panel/blob/2b75db15/app/jobs/cleanup_retention.py).
Its [Node logs route](https://github.com/PasarGuard/panel/blob/2b75db15/app/routers/node.py#L340-L348)
streams live events, not a raw SQL archive. These are comparison points, not
features to copy into WayLane's separate traffic history scope.
## Contract for a future implementation

1. Keep append/entitlement accounting authoritative in the panel. Export a
   bounded, retryable, stable-ID usage fact to the analytics store after
   business commit; deduplicate on that ID. A failed analytics export must
   not grant access or falsify quota. Each source and unit is separately
   identified; never infer BlazeCore or historical CPU/RAM from Xray traffic.
2. Model UTC bucket, observed interval, canonical opaque subscription/node
   identifiers, direction and byte counts. Preserve the final observed
   identity/labels necessary for an authorized report, not any credential.
   A deleted registration must not delete all retained facts via a live
   foreign-key cascade. Treat absence as unknown, not zero. Before choosing
   anonymisation and raw/aggregate retention periods, agree on who may see
   a removed subscription or node and for how long.
3. Rehearse on independent synthetic data and backups: compare event/query
   throughput, disk growth, window boundaries and restore time at realistic
   cardinality. Include replay after restart, duplicate/late events, two
   owners with identical labels, read-after-delete behaviour, and a restored
   analytics DB catching up from a durable cursor. Demonstrate that restoring
   analytics cannot restore or change subscriptions or live Node state.
4. Only after a separate rollout decision, add mirrored exports and compare
   read results through phased rollout. Keep existing reads until parity and
   recovery have both been proven. Switch back to the existing reader without
   changing accounts if the analytics store is unavailable. Backfill only
   verified records whose retention allows it; no claim to recover facts
   already removed by a cascade.

No migration, exporter, backfill, purge or environment change is part of this
decision. The first proposed future action is a disposable benchmark and
backup/restore rehearsal, not a cutover.
