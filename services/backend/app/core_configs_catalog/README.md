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

Migration `c8d762aa9031` adds placement metadata to existing bindings;
`ef64a9c175ab` adds editor revisions and encrypted history. Merge head
`b84d1e6ac209` joins the unchanged Subscription Access ancestry and adds the
checked apply-plan table. These migrations do not rewrite legacy ciphertext,
reassign profiles, or remove standalone WireGuard state.
