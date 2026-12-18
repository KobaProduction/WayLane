"""Explicit job owners for the UUID-first WayLane Backend.

The legacy PasarGuard NodeService jobs (Node health probes, bridge heartbeat,
node reset and reset-on-read usage RPC) are intentionally not loaded.
Autonomous Nodes report health/usage through authenticated binary WSS and
persisted Node Registry instead. Other product and notification jobs retain
their established scheduler entrypoints and configuration gates.
"""
