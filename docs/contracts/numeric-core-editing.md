# Numeric Core editor identity and concurrency

Numeric Xray and WireGuard (including AmneziaWG) documents use the existing
`/api/core/{id}` path. The row supplies the engine. A missing edit discriminator
retains that engine; an explicit engine change still requires assignment and
preset admission before validation. An unknown stored engine must not open in
the Xray editor. A missing runtime projection is not a request for Core 1 and
cannot justify a live-only apply decision.

The full editor and catalog dialog submit the revision which belongs to their
loaded document as `expected_revision`. A dialog opened on an older catalog
row cannot silently adopt a later revision. With no valid revision, editing
cannot save; a stale revision is rejected as 409 and the editor keeps the draft.
The database still uses an atomic revision comparison even when an early
request check has already succeeded.

For existing external clients, an ordinary revision-less numeric PUT remains
supported. It compares with the revision loaded by the current request, so it
does **not** prevent overwriting an older client draft after another edit.
New callers must submit `expected_revision`. A future mandatory precondition
needs a compatibility rollout. Revision omission is not a supported panel
editing path.

BlazeCore's UUID catalog and protected, revision-fenced native document API
remain separate; the common editor shares presentation, identity routing and
capability contracts, not serialized engine configuration or secret material.
