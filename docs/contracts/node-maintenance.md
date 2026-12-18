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
