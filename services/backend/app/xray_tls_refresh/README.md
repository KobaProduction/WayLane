# Xray TLS rotation delivery

Manual rotation, the scoped webhook and a changed ACME renewal stage refreshes in
the same database transaction as the protected certificate. ACME commits its
ready state with this work; there is no post-commit Classic Node callback.
A certificate error or a ledger error commits neither side.

- The existing rotation response key `agent_count` reports actual generation
  writes. `bound_agent_count` includes skipped targets, and
  `deferred_agent_count` counts retry intents accepted for this rotation.
  These counts do not claim a successful TLS handshake. Saved-Core dependent
  blocks still require a separately authorized application.
- Rotation holds the preset before reading its bindings: a new bind's preset
  key-share must finish first or see the committed revision. It then locks
  desired rows in node UUID order, before ledger rows. The retry worker also
  locks desired before ledger and never claims a preset lock.
- Pending operations are left intact. A failed generation CAS or a pending
  node stores a credential-free `(node_uuid, preset_id)` intent. Stopped, absent
  or revoked nodes are not started; unbound intents are retired. A successful
  reconfigure consumes same-node intents atomically, because authenticated WSS
  materializes all current bindings into the new generation.
- The scheduler leader polls bounded due nodes. It only writes SQL; private
  material remains in the existing authenticated delivery path. A crash
  before commit leaves the intent intact. A crash after commit leaves a
  real queued generation. Do not equate either with applying a certificate
  on a remote node.

Migration `e4ab9fc21d76` is additive and has no backfill or legacy changes.
