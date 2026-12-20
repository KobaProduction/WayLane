# BlazeCore official release catalog

## Selecting a Core image

In the Node overview, select BlazeCore, the channel, the version and
optionally a saved configuration. This changes the Core inside the private
rootless Docker engine. The installed Agent, Node image, and enrollment
remain in place. The panel resolves the version to an approved Linux amd64
image in `ghcr.io/kobaproduction/blazecore` and sends a digest-pinned image.
An arbitrary tag or digest supplied by the browser cannot authorize a pull.

Stable releases require matching source, image metadata and verified
official build attestation. The **Prerelease** selector also lists Nightly
images. A Nightly can come from an official prerelease or a successful
push build of the official master branch whose commit and run number
match a unique versioned GHCR tag. A workflow run or registry tag alone is
insufficient. Prerelease and Nightly images still require a matching source
commit, version, platform and immutable digest. Missing attestation does
not block these images. A version already represented by a release is
not listed again as a workflow build.

## Registry access

One shared GHCR account in the panel can read the approved Node and
BlazeCore packages. Check pull access to each package separately. The
panel stores the encrypted credential and exchanges it directly at GHCR
for a temporary pull token scoped to the requested image repository.
The control command pairs that repository token with the exact selected
digest. GHCR's pull scope covers the image repository. The command
and runtime checks restrict the requested digest.
The Node receives only the short-lived pull grant for the requested
package. The Agent receives its own package grant when updating Node.
The shared password must never enter runtime messages, browser readbacks,
logs, progress events or receipts. Require the corresponding pull
capability for a private image. A failed pull cannot authorize a fallback
to a different version, registry or distribution.

## Installation, switch and recovery

The panel checks the selected release ID, catalog revision, artifact digest
and Node generation again before changing the runtime. An initial install
uses an available, empty or confirmed stopped slot. A switch of an occupied
slot binds the source engine, generation, runtime state and configuration
revisions to the reviewed target. The server owns preparation, cutover and
recovery after the switch is accepted. It checks the selected configuration
before interrupting the previous Core and retains a rollback snapshot.
A rejected preflight leaves the previous state intact. A failed cutover
must report whether the prior state was restored. The browser may observe
the operation after reload and must never implicitly submit it again.

The same selector keeps a running Xray installation on its in-place
version update path when the assigned profile and revision stay the same.
Changing the version together with a profile or revision requires one
server-side switch that prepares both changes before stopping the Core.

When enabling a disabled Core with a different configuration or revision,
the same switch operation uses the pinned image without a fresh release
selection. A detached Core also requires this operation. If the required
pin is unavailable, the panel rejects the request. An unchanged, attached
Core can resume directly, including an empty Core. The previous profile
must never be enabled as an intermediate step before applying a newly
selected one.

Only matching operation, generation and runtime evidence can establish
the active version. A queued request does not prove readiness. Confirm
the applied profile and group bindings, current access leases and actual
traffic separately. Manage access through groups and configurations and
manage certificate bindings in the TLS workspace.

## Legacy public archive provider

The separate archive API retains its own verification and acceptance
requirements for existing installations. The overview selector uses OCI
images. It never falls back to archives. The legacy archive provider
requires an official named Stable or Nightly release, exact tag commit,
verified bytes and an official build attestation for the archive itself.
Do not infer archive eligibility from the OCI prerelease policy.

### Public archive prepare and confirm

1. While the current Core and its grants still run, prepare an independently
   sandboxed candidate without public listeners or writes to active state.
   Fetch its exact artifact, verify its bytes and platform, test the actual
   executable version, validate the exact saved profile and bound certificate
   inputs, and prove private Runtime and Access readiness. Pin the candidate to
   the current Node, running container, artifact, generation, profile revision
   and epoch. Never send a bearer, subscription or private configuration in the
   operator status receipt.
2. Keep the known-good prior process/container identity, artifact and applied
   profile available for rollback. Enter cutover only with explicit scoped
   confirmation, a matching baseline and local durable state separating
   prepared from committed. The stable Agent/enrollment must remain unchanged.
3. Switch inside the owner-only rootless daemon; verify the exact candidate and
   restore matching public profile/group and grant synchronization before
   reporting success. On failure, stop only the identified candidate and
   restore/verify the exact prior Core and its profile. Connection interruption
   and epoch changes are possible; do not label it a zero-downtime update or
   report rollback healthy if readback is missing.

An official GitHub Linux archive is a *separate* distribution, not an OCI
digest, mirror, or automatic fallback. Its operation requires a
distinct artifact ID, SHA-256 and exact named signed subject bound to the
official source commit; a bounded verified download and single regular
executable extraction; an independently approved immutable ABI-compatible
Linux amd64 launcher with CA trust; and the same rootless, read-only,
no-new-privileges, dropped-capability runtime and matching receipt. Do not run
the archive on the host. An installed Node without the negotiated archive
replacement capabilities cannot receive this operation.

## Acceptance

Use synthetic catalog and isolated Node/runtime inputs. Include a release
whose registry read is denied; an unsupported architecture/old Node; mutable
tag, stale catalog or generation; interrupted and mismatched receipts; exact
confirmed healthy version; and preservation of existing profiles/bindings when
selection is not possible. For an actual deployment, record build and target
identity, the confirmed runtime/active version, then the matching applied
profile/group and a bounded authorized synthetic traffic check. Never claim
traffic from registry, catalog, queued, or health-only observations.

### Archive-specific acceptance gates

The legacy provider requires a published artifact for the reviewed version. It has a GitHub
release and asset identity, source commit, byte count and archive SHA-256;
the separately verified launcher is not the Core artifact. The only approved
launcher for this support level is the signed Linux amd64 Google Distroless
CC Debian 13 image with the repository-pinned leaf digest. A new Node capability
is required; this must not be sent to a pre-existing Node merely because that
Node can manage historical or official OCI images.

The v0.33 executable and the Node-equivalent strict v1 configuration have been
checked in that launcher with networking disabled, an owner-only private Unix
socket directory, read-only root and mounts, zero added capabilities, and
no-new-privileges. This is measured ABI/configuration acceptance, not proof of
an installer, ingress, actual admission, or a switch on a running DEV Node.

A prepared operation is independent of the current lifecycle generation and
must not affect production protocol loops that renew grants, apply eligible
revisions, or report usage. The old runtime may progress normally while the
prepare runs. Changed role eligibility revokes access normally; changed
assignment, profile, TLS, runtime epoch, selected asset or approval invalidates
the prepared baseline. No queued result or ephemeral session-local cache can
survive these fences as valid confirmation. Avoid storing secrets in operation
snapshots or output.

After explicit confirmation, only the previously identified managed child is
eligible for cutover. The agent/Node installation, enrollment, public service
and unrelated children are not target resources. Retain the prior artifact and
profile until the same operation has authenticated proof of the new artifact,
private management, actual profile revision and eligibility. If restoring the
prior process requires a restart, require the new observed epoch and freshly
derived approvals; do not make a prior lease current by copying its receipt.
If recovery cannot be verified, expose that as uncertain and keep the exact
owned prior and candidate evidence available. Do not retry an uncertain commit
implicitly or ask an operator to use the unrelated destructive Stop action.
