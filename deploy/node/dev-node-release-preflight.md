# WayLane DEV: one independently replaceable Node

This procedure prepares, but cannot submit, an update of the **inner WayLane Node**.
It does not update the installed Agent, restart a Core, publish an image, or
modify a Coolify resource. The sole supported deployment scope here is the
documented [Koba/tambov WayLane Development Node](../../docs/deployment/README.md):
`https://dev.waylane.koba.nexus`, resource `WayLane / Node`, discovery source
`/deploy/node/discovery/docker-compose.yaml`. The real Node UUID is never guessed.

## Obtain independent evidence

1. After a validated Node code push to WayLane `main`, the official Node
   workflow automatically increments `node-vMAJOR.MINOR` and publishes Linux
   amd64 to `ghcr.io/kobaproduction/waylane-node`. The Git tag is written only
   after the image and receipt have been verified. Major is set in
   `services/node/VERSION_MAJOR`; minor is computed from existing release tags.
   Do not publish a GitHub Release or create a dated tag to trigger this
   workflow. Installation remains a separate, explicitly authorized operation
   pinned to the immutable OCI digest; publication changes no live runtime.
2. Open the **successful** `Publish independently replaceable WayLane Node` run
   in `KobaProduction/WayLane`. Verify its exact tag, checked-out full commit,
   run ID and attempt against the already accepted source. Download that run's
   `node-release-receipt-<run-id>-<attempt>` artifact. Copy the hash for
   `node-release-receipt.json` from the official job summary, **not** from an
   untrusted file or the artifact ZIP digest. The job hashes the published OCI
   index and amd64 manifest and checks the pulled immutable image's config
   digest, Linux amd64, source revision label, and Node entrypoint. This is
   evidence from the trusted CI job, **not** a detached signature or proof that
   the image is deployed. Do not mark an unverified job or manually typed
   receipt as trusted. If local policy requires separate signature
   verification, perform it through the approved official verifier before
   trusting the release; this script does not add a signer or verify a signature.
3. Independently confirm the same dedicated DEV enrollment in the approved DEV
   panel/deployment inventory. Pick a fresh 128-bit hexadecimal **challenge**
   (not a credential). Save only the sanitized observation below, assembled
   from the trusted current Node enrollment/telemetry view and the latest
   `GET /api/node-registry/nodes/<uuid>/operation` response. Record its hash at
   capture. Check the observed Node UUID against the owner-approved DEV Node,
   and independently copy the current immutable Node digest and current
   operation generation. Use a fresh authenticated binary WSS observation:
   `node.release.v1` is negotiated only when the existing private Agent v1
   lifecycle read succeeds. A global or old heartbeat, unknown prior image,
   seed-only install, or missing approved DEV binding is not evidence.

Use only this schema for the local observation. The literal placeholders below
are not deployable values. Do not put an authorization header, cookie,
registry username/password, Node token, private key, or profile data in either
file or in the command arguments.

```json
{
  "schema": "waylane.dev-node-operator-observation.v1",
  "environment": "WayLane Development",
  "panel_origin": "https://dev.waylane.koba.nexus",
  "resource": "WayLane / Node",
  "deployment_source": "/deploy/node/discovery/docker-compose.yaml",
  "challenge": "32 lowercase hex characters from this capture",
  "observed_at": "UTC timestamp at this capture",
  "session_transport": "authenticated-binary-wss",
  "enrollment": {
    "node_uuid": "the approved DEV Node UUID",
    "status": "approved",
    "last_seen_at": "fresh UTC telemetry timestamp from this Node",
    "node_image": "ghcr.io/kobaproduction/waylane-node@sha256:<exact current digest>",
    "capabilities": ["node.release.v1", "docker.rootless.inspect"]
  },
  "operation": {"node_uuid": "the same approved DEV Node UUID", "generation": 0, "status": "idle", "phase": "idle"}
}
```

Project only the listed fields from the two sources. Use the actual observed
operation generation and status even when they differ from the example. The
script performs **no** network or Docker access, never reads credentials,
and cannot verify the authenticity of a local file unless its independent
trusted checksum is known. The operator owns that trust decision.

```sh
python3 deploy/node/scripts/check-dev-node-release.py \
  --observation dev-node-observation.json \
  --trusted-observation-sha256 "$OBSERVED_SHA256" \
  --release-receipt node-release-receipt.json \
  --trusted-receipt-sha256 "$RECEIPT_SHA256_FROM_VERIFIED_CI" \
  --dev-origin https://dev.waylane.koba.nexus --node-uuid "$APPROVED_DEV_NODE_UUID" \
  --challenge "$THIS_CAPTURE_CHALLENGE" --expected-generation "$CURRENT_OPERATION_GENERATION" \
  --current-image "$CURRENT_EXACT_NODE_PIN" --expected-source-sha "$ACCEPTED_FULL_COMMIT"
```

## Act only through the existing operator path

Review the plan against the still-fresh DEV panel before taking any action.
The emitted body is the existing `nodes:update` operator operation, not a
command to run automatically. The normal UI submits it by exact Node UUID
to `POST /api/node-registry/nodes/<uuid>/operation`. The expected generation
is for the **Node release operation**, not for Xray, BlazeCore, or a
subscription. Use that ordinary panel path, with an explicit human decision.
If the observation expired, the operation generation changed, the prior
rollback pin cannot be confirmed, or any unrelated operation is active,
refresh evidence instead of trying an alternate registry or bypass.

The canary has succeeded only when all of the following are true:

- The exact queued operation ID, image digest, and next generation are visible
  for the intended DEV UUID; it then reaches `succeeded/completed`, from the
  fresh authenticated Node session reporting that same image digest. A CI tag
  or a local Docker start is not enough.
- The previous exact pin is identified, the same Agent stayed in place, and the
  existing healthy managed Core and its running profile did not change.
- A dedicated synthetic DEV subscription still passes authenticated
  bidirectional traffic through the same intended Node. This is a separate
  check; do not record a Core replacement or grants as applied by a Node
  release operation.

With the installed Agent's normal lifecycle, the new immutable image is pulled
before stopping the old Node. If new WSS proof does not arrive, follow the
operation to an explicitly verified rollback. Fresh WSS from the original
Node UUID and **old pinned digest**, plus the same traffic check, prove
recovery. `rollback_unverified`, an ambiguous restart, and stale reports
are blockers. No second update and no Agent/production action are automatic;
an authorized rollback request, if required, uses a freshly observed Node
operation generation.
