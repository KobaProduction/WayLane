# Node maintenance and manual reconciliation

**Default:** retain the current runtime and access grants. Show only the
desired and reported generation/profile revision that each supported reader
actually returned. Missing acknowledgement is unknown. A control-plane
report is not a measurement of client traffic.

[PasarGuard separates reconnect from manual
subscription sync](https://github.com/PasarGuard/panel/blob/main/app/routers/node.py),
and treats enabling and disabling a registered node as administration of
the same record. Its API can request a wholesale user flush. Do not copy
that default into a WayLane subscription projection.

In WayLane, revoke is not reversible maintenance; it cuts the enrollment
identity. Reconnect and update are the two supported general Node operations.
Existing core-level desired-generation changes apply to named drivers, not
to a generic node maintenance state. Replacing users on one Xray inbound
also is not a cross-engine subscription reconciliation command. These
operations must keep their current labels and effects.

## If Node maintenance is added separately

Use an explicit, default-off, reversible **control-plane maintenance** state:
keep enrollment, desired profile and existing runtime, but hold new assignments
and automatic subscription changes for that node. Show what remains running.
Resume reconciles from the newest reviewable desired state; it does not
resurrect revoked credentials, restart VPN traffic, or replay a stale
generation. Traffic draining, stopping a core and revoking a node remain
separate privileged operations.

## Manual synchronization of managed Xray subscriptions

This is one explicitly confirmed operation for one approved Node, not Node
maintenance, reconnect, revoke, deployment, or a bulk user flush. Preview
shows the selected Node and the currently
applied Xray generation and source Core ID. Confirm that exact generation
and source; a later saved editor revision is not applied by manual sync.
The request requires both the existing nodes.update_core permission and full subscriptions.read scope. Unavailable, pending and
reported outcomes remain distinct in the operator interface.

The Panel projects current eligible subscriptions using the same admission
rules as automatic reconciliation. Runtime support is negotiated on the
current authenticated binary WSS session with
`xray.managed-subscription-sync.v1`. The existing v1 `desired` envelope scopes
`operation=sync_users` and payload `action=sync_users` to `xray/default`.
The payload includes the previous `applied_generation`, followed by its next
generation, and the exact sorted, unique `managed_inbound_tags` (1-16).
The VMess, VLESS and Trojan driver compares the previously applied profile
and the healthy running private Xray socket. Out-of-scope listener, TLS,
routing, outbound or account differences fail closed. Only per-UUID
changes are sent to the existing Xray handler; no handler is replaced, and
no Node, core, or VPN interface is restarted. The optional protocol fields
are absent for existing commands; the stable Agent is not involved and
BlazeCore has no manual parity claim.

Xray configurations with inline private keys or TLS preset references
require `xray.private-tls.v1` on the current authenticated session. The
Panel checks this before deployment, switch preparation, enable and
subscription sync. Update Node before sending these configurations. Node
extracts private material into protected files and stores file references
in the runtime configuration and saved state. It rejects the retired
detached `tls_certificates` field.

An accepted Panel request is only queued. A matching Node result includes
`core_id=xray/default`, the exact generation and `operation=sync_users`.
Only a matching `running` result advances the applied generation, after
Xray has acknowledged each account change and the Node has persisted the
outcome. A stale, superseded or unacknowledged request is not success.
An interrupted request is not blindly repeated; report uncertainty if the
Node cannot confirm the exact durable request outcome. A failed runtime
operation may require operator inspection if the inverse changes could not
be confirmed. This is control-plane evidence, not a live client-traffic
measurement or a statement that existing sessions disconnected.

Source coverage includes bounded scope, no flush or profile change, and exact
replay/result handling. Real compatible Node and client traffic remain
separate acceptance evidence; this contract does not authorize either a
Node rollout or live runtime changes.

## Install an official Core version

Open the selected Node's **Core versions** settings, choose Xray or BlazeCore,
select a version and press **Install**. A preceding version uses the same
procedure. This operation changes only the chosen Core. It does not update
the Node image, reinstall the Agent, modify enrollment, or use the standalone
Stop action. An old Node or a Node without a safely applied Core profile may
not be eligible. Do not copy a configuration or subscribers between engines
to make an unavailable release selectable.

- Xray uses a published release from [XTLS/Xray-core](https://github.com/XTLS/Xray-core/releases)
  with its official versioned OCI manifest. WayLane verifies the immutable
  target container, Linux amd64 manifest and config bytes from the official
  registry. The Git tag identifies release metadata, not cryptographic source
  provenance for the OCI image. Stable and announced prerelease versions are
  distinct; a registry alias is not an official Nightly.
- [BlazeCore](blazecore-release-catalog.md) uses the official published archive
  in this workflow and checks its signed provenance on prepare. The version
  and channel identify the offered artifact, not a mutable OCI channel.

The same deliberate install can stage and confirm only its matching fresh
operation. Staging keeps the old runtime serving and checks the proposed
version, immutable artifact and unchanged private profile before any cutover.
The cutover may briefly interrupt only the selected Core; the old owned
runtime remains available to restore on failure. Access and certificate
changes must retain their normal authorization and reconciliation. The Xray
desired-generation fence prevents other operations replacing the release
during cutover; blocked subscription changes are retained on the affected
Node for replay, not dropped or broadened to all Nodes.

Accepted and prepared operations are not active versions. The current
installed-version evidence comes from the same authenticated Node's measured
actual executable, exact artifact and matching generation; BlazeCore also
requires the matching applied profile and reconciled access before serving
is confirmed. If that evidence is stale or unavailable, the panel does not
infer a version from a requested tag, or assume the prior Core has recovered.
Neither receipt alone is evidence of client traffic.
