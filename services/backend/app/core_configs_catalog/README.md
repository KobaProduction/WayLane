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
- Pointers are absolute RFC 6901 paths rooted at an original array index.
  The bound entry identity is checked again on every compilation; reordering
  or replacing an entry with a different identity fails closed. Overlays cannot
  silently create a new property or reuse a target claimed by another block.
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

Schema migration: `c8d762aa9031_native_preset_overlays.py` extends the existing
bindings table. Old bindings default to `append`, retain revision pins, and
are copied with their source Core. No legacy shadow table is created.
