# Shared core configuration documents

The editor keeps one encrypted JSON v1 source. Both targets resolve the same
protected bindings before applying their engine-specific representation.
BlazeCore consumes the native document. Xray converts supported listeners
and routing in memory. The editor previews the document without choosing a target.
Node selection, assignment inventory and deployment use the Xray projection. A partial result reports each omission by name and reason.
An unsupported route excludes the affected listener. A document without
any supported listeners cannot be assigned to Xray.

Xray supports managed packet-up XHTTP, single-target VLESS REALITY,
single-target TLS with a referenced certificate and static VLESS or Trojan,
and basic WireGuard. AmneziaWG parameters remain in the source. Clients
must use ordinary WireGuard on an Xray deployment. Only managed listeners
receive group credentials. Xray-only assignments expose their managed
tags to subscription hosts. A native assignment or explicit external
visibility exposes the source document's available host entries.

The desired Xray snapshot seals private fields per node. A TLS reference
retains its catalog ID and resolves current PEM material for delivery.
Existing numeric Xray records retain their own editor and binding lifecycle.

## Protected document composition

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
- `compose_entries` is the shared private composition step. It
  appends whole entries before applying overlays, checks pins and identities,
  and refuses stale or invalid dependencies. Neither saved ciphertext nor
  public HTTP responses include expanded referenced material.
- Floating references resolve the newest source revision on next explicit
  apply. TLS rotation can also trigger a runtime refresh for assigned cores.

The editor and checked Hot Swap accept explicit JSON v1 documents only.
Existing saved or assigned legacy profiles stay unchanged and are not opened
or replaced by the modern editor. A listed Node is only eligible for a check;
confirming a change requires a successful preview from its running Core.
Rollback is offered only for a recorded modern applied profile.

## Portable preset semantics

The reusable catalog advertises three `engine=any` semantic kinds rather
than treating engine JSON as interchangeable:

- `shared.reality`: X25519 material and explicit short IDs. BlazeCore
  merges only those fields into one existing indexed VLESS target, preserving
  its destination, inner identity and unrelated settings. Xray projects the
  identity into its existing managed REALITY inbound binding.
- `shared.vless`: matching server decryption and client encryption
  representations. BlazeCore projects decryption only into an existing
  managed packet-up VLESS slot; if it has a public mapping, its separately
  configured client encryption must exactly match. Xray uses its native
  VLESS settings and public client projection.
- `shared.routing`: ordered exact DNS names with direct/reject actions.
  BlazeCore inserts rules before the original fallback without reordering
  original rules. Xray only replaces its managed or otherwise empty rule list
  and requires the corresponding direct/freedom or block/blackhole outbound.

An Xray projection pins both the source revision and the resolved material.
The existing Xray catalog row stores public metadata, the protected reference
and an encrypted dependency proof rather than copying private keys/decryption.
Bindings require the observed Core revision. Referenced material cannot rotate
under a bound Xray projection; attach a separate projection to change it.
BlazeCore keeps its existing pinned and floating modes. Semantic slots cannot
overlap other protected placements or accept arbitrary raw blocks.

Name-only BlazeCore creation opts into `editor_format: "json-v1"` without
adding a Core update grant. Passing no format preserves the older POST
contract. List format metadata is opt-in, classified server-side, and never
contains stored ciphertext.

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
- Saved inbound queries read the existing source through the catalog adapter.
  The saved inventory and draft preview share a typed, secret-free projection;
  individual listener reads keep their original codec and HTTP contract:
  WireGuard and REALITY require JSON v1; older local proxy and managed XHTTP
  reads continue to use their pilot codec.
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
