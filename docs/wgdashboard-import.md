# WireGuard devices from WGDashboard

The import creates a dedicated subscription and group for the applied inbound.
Each device retains its public key, host address, site networks and endpoint.
Its private key stays on the client. The owner can change both sides of the
connection from the device editor. Copy client settings into the existing
client profile and retain its keys.

The panel stages the devices while the original peers remain in the profile.
The original file still controls connectivity during this stage. Deleting a
staged record cannot withdraw access granted independently by the profile.
Before switching, verify that the Node advertises `blazecore.peer-site.v1`.
For a raw IP listener, check the following on the running Core (tested with
[BlazeCore v0.63 Stable](https://github.com/KobaProduction/BlazeCore/releases/tag/v0.63)).

- `GET /v1/runtime/capabilities` reports `wireguard_peers`, `wireguard_peers_raw_ip`
  and `traffic_stats` at version 1.
- The target listener in `GET /v1/wireguard-peers` and its individual snapshot
  both report `traffic: "raw_ip"`. Match the inbound tag and runtime generation.
- The server uses a directly listening userspace backend and a unique
  `wireguard_name`. Test with an isolated DEV listener first.

Retain an encrypted copy of the active profile. Keep the listener, key, addresses
and routes in place while preparing a revision with an empty `peers` list.
Only a confirmed revision without static peers activates the imported grants.
Restore the previous revision if the new peer set cannot be confirmed.
The import never edits the running profile.

After handoff, the panel issues grants bound to the node, inbound, subscription
and device. Group removal, device deletion, quota exhaustion and access reissue
withdraw authorization. Verify the current settings receipt, both site routes,
per-device traffic deltas and a revoke before switching production.

Use an immutable offline backup with a known snapshot time. Verify the destination
node and inbound first. After applying the WayLane database migration, run the
following from the backend environment with the panel database and encryption
configuration available. The archive reader belongs on the backup host. Pass
only the selected columns over a private pipe. Do not mount or copy the backup
into a running panel or pass a whole peer record to the import command.

```sh
set -o pipefail
sqlite3 -readonly -json "$ARCHIVE" '
  SELECT id, name, allowed_ip, mtu, keepalive, DNS, endpoint_allowed_ip, remote_endpoint,
         total_receive, total_sent, total_data,
         cumu_receive, cumu_sent, cumu_data
    FROM "wireguard-riga"
' | python -m import_wgdashboard --node "$NODE_UUID" --inbound "$INBOUND" \
      --admin-id "$ADMIN_ID" --snapshot-at "$SNAPSHOT_ISO8601" --note "$NOTE" --history
```

By default the transaction rolls back. Add `--apply` to commit. Omit
`--history` for a mirror that should only have the devices. Importing the
same snapshot twice returns the original subscription UUID. A changed owner,
different history policy, partial device set, key mismatch, overlapping network
or changed route cancels the import. Reconcile conflicts before proceeding.

The archive holds cumulative and current counters in GiB, viewed from the server.
Client upload equals received bytes and download equals sent bytes. These values
are an opening snapshot, separate from hourly measurements, quota and last
traffic time. There is no inference of activity between the snapshot and the
first confirmed reading. Do not add these counters to live samples.

BlazeCore 0.59 lacks managed raw IP peers. Keep static peers in place on that release. WayLane only
attributes live peer usage to confirmed identities for the active node,
generation, epoch and revision. An archive alone cannot establish that identity.
