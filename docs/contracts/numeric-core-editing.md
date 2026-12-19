# Numeric Core editor identity and concurrency

Active numeric documents are Xray and use the existing `/api/core/{id}`
path. A missing edit discriminator retains the row's type. A legacy or unknown
stored engine cannot open in the Xray editor or be relabeled as an active
engine. A missing runtime projection is not a request for Core 1 and cannot
justify a live-only apply decision.

Former standalone WireGuard/AmneziaWG numeric records retain their IDs,
configuration and bindings. The privileged `GET /api/cores/legacy` catalog
returns only ID, name and type for them. They are excluded from active
listing, editing, reset, deletion, reordering and assignment. Retirement
does not implicitly detach a node or convert a record. WireGuard/AmneziaWG
settings inside a supported engine follow that engine's own document contract.

The full editor and catalog dialog submit the revision which belongs to their
loaded document as `expected_revision`. A dialog opened on an older catalog
row cannot silently adopt a later revision. With no valid revision, editing
cannot save; a stale revision is rejected as 409 and the editor keeps the draft.
The database still uses an atomic revision comparison even when an early
request check has already succeeded.

For existing external clients, an ordinary revision-less Xray PUT remains
supported. It compares with the revision loaded by the current request, so it
does **not** prevent overwriting an older client draft after another edit.
New callers must submit `expected_revision`. A future mandatory precondition
needs a compatibility rollout. Revision omission is not a supported panel
editing path.

BlazeCore's UUID catalog and protected, revision-fenced native document API
remain separate; the common editor shares presentation, identity routing and
capability contracts, not serialized engine configuration or secret material.
