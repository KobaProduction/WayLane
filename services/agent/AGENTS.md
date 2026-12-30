# Stable WayLane Agent

Read the thin Node and Agent contract in root AGENTS.md and services/agent/README.md.
Keep this supervisor independent of Core versions, protocols, configuration,
peer policy and subscriptions. A new Node or Core release must work with
the installed supervisor when its private API is unchanged. The Agent owns one
private rootless Docker daemon and the independently replaceable Node image.
Only the Node owns Panel WSS and manages VPN Cores. Agent local management
uses versioned Unix-only API; never accept arbitrary image references.
Do not add an additional public management endpoint or host Docker socket.
