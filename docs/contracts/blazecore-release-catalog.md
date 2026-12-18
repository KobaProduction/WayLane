# BlazeCore official release catalog

The existing Agent continues to manage the installed Node. It is not replaced
by a Core release. In DEV, the operator selects an official release by version
in the Node's **Core versions** settings with BlazeCore selected. A separate
legacy OCI operator API remains for supported, already-stopped targets; it is
not exposed as a second way to install from the version selector. Server-side
GitHub metadata, the exact commit
behind the tag, an immutable Linux amd64 OCI identity, and verified official
provenance are distinct checks. A GitHub release or a mutable OCI tag alone
cannot authorize a deployment. Old approved legacy image pins and already
running cores retain their meaning.

The request is bound to the reviewed catalog revision, artifact digest and
Node generation. The private control connection must negotiate the specific
official-release capability. Queued shows accepted work, not a loaded Core.
Only the matching Node generation, exact measured version and immutable
artifact receipt can make the version active. Runtime acknowledgment does not
by itself prove restored profile, group binding, access leases, or real traffic.

## OCI compatibility path

Selecting a release alone never stops a running Core. The existing independent
Stop command interrupts connections and may clear the public profile and group
binding; it is not an update step. The direct OCI deploy path still requires
an explicitly approved, empty or already-confirmed stopped target. Verify
artifact pull/readability and Linux amd64, then actual private management
readiness. Do not select a private image using Node-image credentials, substitute
a different old pin, or interpret failure to pull as permission to use another
registry. A separate Core-only read identity must have legitimate package
permission and an approved delivery and storage path; the existing Node image
credential is not reused.

## Official archive: Stable and Nightly

The selector offers the official BlazeCore public Linux amd64 archive if the
named artifact is available and the Node supports the workflow. The publisher
publishes the numbered `vN.N` archive as a named Nightly prerelease and may
later promote the same tagged, signed bytes to Stable. The same release is
never listed twice. A mutable tag, workflow-only build or historical orphan
tag does not constitute a Nightly release. If there is no distinct eligible
Nightly, the selector says so. For either channel, preparation rechecks the
reviewed catalog revision, exact tag commit, archive bytes and the official
build attestation. The published digest alone is not the attestation.

One deliberate **Install** authorizes both phases below for the same selected
version, target and serving baseline. Preparation occurs automatically; it is
not a second user action. A changed scope, expired or lost confirmation, or
an unknown response must not automatically resume or resubmit.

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

The selector chooses the published, supported artifact for the reviewed version. It has a GitHub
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
