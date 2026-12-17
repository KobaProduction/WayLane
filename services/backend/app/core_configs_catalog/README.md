# Saved BlazeCore Core composition

Saved native entries are encrypted, independently schema-checked, and are not
returned as plaintext in Core editor GET responses. The protected block catalog
stores encrypted documents. `blazecore_preset_bindings` stores only a Core ID,
block ID, optional pinned revision, placement mode, JSON Pointer, and original
entry identity. This is **not** a second copy of the native configuration.

- `append` preserves pre-existing whole-entry bindings and allows only the
  supported `native.listener`, `native.egress`, and `native.entries` kinds.
- `replace`, `merge`, and `concat` target an **existing field** in an existing,
  named native entry. Other block kinds may be used if their engine is
  `any` or `blazecore`, and the compiled native graph validates.
- New pointers are absolute RFC 6901 paths rooted at a named JSON v1 object.
  The bound object or nested target identity is checked on every compilation;
  overlays cannot retarget a different identity, silently create a property,
  or reuse a target claimed by another block. Existing persisted pointers are
  not rewritten during migration.
- At preview/attach, the Backend resolves nested block/TLS references in
  trusted memory, validates native bounds and publication compatibility, and
  returns **only** names, placement metadata, and revision indicators.
  The full native CLI parser preflight is Node's responsibility at explicit
  apply; editor preview is not a live traffic or Node acceptance test.
- `compiled_saved_entries` is the only private Node-facing entry point. It
  appends whole entries before applying overlays, checks pins and identities,
  and refuses stale or invalid dependencies. Neither saved ciphertext nor
  public HTTP responses include expanded referenced material.
- Floating references resolve the newest source revision on next explicit
  apply. TLS rotation updates the dependency impact graph, **not** every
  running Node automatically. Runtime `applied/failed/retry` delivery remains
  a separate operational contract.

The editor and checked Hot Swap accept explicit JSON v1 documents only.
Existing saved or assigned legacy profiles stay unchanged and are not opened
or replaced by the modern editor. A listed Node is only eligible for a check;
confirming a change requires a successful preview from its running Core.
Rollback is offered only for a recorded modern applied profile.

## Application boundaries

- `app.core_catalog_records` owns saved-record reads, rename/copy/delete fences,
  applied-profile capture, and assignment inventory. SQL owns the transaction
  and passes protected snapshots without decrypting them for capture.
- `app.core_catalog_fields` owns revision-fenced native form writes and the
  canonical JSON v1 codec. Encryption, whole-graph validation and writes remain
  at the adapter boundary.
- `app.core_catalog_bindings` owns the public workspace, standalone preview,
  attach/detach and ordered multi-change draft planning. The workspace exposes
  only safe metadata and coarse candidate shapes; it does not resolve a
  protected block. Planning does not write. The existing final save retains
  its transaction and revision CAS for the document and all normalized
  binding changes, in their original order.
- Under `/api/core-configurations/blazecore/{config_id}`,
  `GET /preset-bindings` reads the workspace. `POST /preset-bindings/preview`
  plans one attachment; the `POST /preset-bindings` and
  `DELETE /preset-bindings/{block_id}` actions update only the catalog.
  `POST /editor-document/preview` and `PUT /editor-document` use the
  multi-change planner for previews and saves, respectively, including
  renamed targets. None of these operations applies a configuration to a Node.
- Private compilation keeps the same `compiled_saved_entries` entry. Its
  `_compose` adapter now injects protected resolution and validation into
  `app.core_catalog_bindings`: exact target identity precedes resolution,
  whole-entry appends precede ordered overlays, and TLS placement is enforced
  before final native/publication validation. Protected resolution checks the
  locked revision, engine/kind, exact WireGuard slot and TLS field shape in
  the pure catalog policy. SQL locking, material resolution and certificate
  verification remain in the private adapter. The protected payload,
  checked-apply receipt and Node wire contracts are unchanged.
- The ordered reasons for assignment inventory and checked preview belong
  to the pure saved-record policy. `repository.assignment_targets` selects
  approved, running, settled Nodes and evaluates legacy, capabilities and
  runtime facts lazily when that policy requests them. This is not the
  locked write-time admission or compare-and-set. The remaining typed
  readers, pilot compatibility forms and native validation are unchanged.

Migration `c8d762aa9031` adds placement metadata to existing bindings;
`ef64a9c175ab` adds editor revisions and encrypted history. Merge head
`b84d1e6ac209` joins the unchanged Subscription Access ancestry and adds the
checked apply-plan table. These migrations do not rewrite legacy ciphertext,
reassign profiles, or remove standalone WireGuard state.
