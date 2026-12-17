# WireGuard range admission

Core creation, update, and Xray history restore validate the effective
persisted document, including the stored engine and exclusion sets when
omitted in an update. Identical canonical client networks continue to share
one pool; partially overlapping networks across Core configurations are
rejected before publishing a configuration.

The owning SQL transaction protects the predicate until the Core row commits.
PostgreSQL and MySQL/MariaDB lock the seeded, API-protected default Core
`id=1` (identifier only), before locking any other Core row or querying the
fresh inventory. MySQL's current-read inventory locks in ascending primary
key order and excludes the Core being updated, so the existing editor CAS
does not silently refresh its own revision. PostgreSQL requires READ COMMITTED
for a fresh scan after waiting; it never changes the request's isolation.
Its shorter existing lock timeout is respected, otherwise a three-second cap
is local to the transaction and restored automatically on commit/rollback.
An absent owner or incompatible database state fails closed.

SQLite promotes the existing transaction with zero-row DML before the scan;
it does not alter a Core row or restart the transaction. SQLite busy or stale
read-snapshot promotion failures return a retryable conflict. The guarded
create path reuses its write transaction instead of issuing a second BEGIN.
Other Core operations, post-commit pool/host refresh, runtime dispatch,
permissions, JSON, and WireGuard allocation rules are unchanged.
